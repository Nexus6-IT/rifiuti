// Versamento dei pacchetti al conservatore di UNA azienda (C6, piano conservazione §4.4 e §4.7). Lo chiama il job
// `ConservazioneVersamentoJob` azienda per azienda; i test lo chiamano direttamente.
//
// Un giro fa, in quest'ordine:
//   1. stalli: `IN_VERSAMENTO` fermo da piu' di 15 minuti -> `INCERTO` (il processo e' caduto a meta' versamento: non
//      si sa se il conservatore ha ricevuto i documenti; la riconciliazione, C8, lo scopre con `cerca()`). Vale anche
//      con l'interruttore spento: non chiama nessuno;
//   2. versamenti (solo se l'interruttore globale, `versamento_attivo` e la verifica lo consentono), UNO ALLA VOLTA:
//      prenota un solo pacchetto `DA_VERSARE` scaduto (transazione a se': il commit di `IN_VERSAMENTO` precede
//      qualunque chiamata esterna), poi lo versa e scrive l'esito. Un pacchetto che non si puo' prenotare (per
//      esempio incompleto) resta `DA_VERSARE` e non ferma gli altri.
//
// Regole che questo file rende vere (vincoli di C1/C2/C4/C5 e review):
//   - ORDINE DEI LOCK: sempre configurazione (`FOR SHARE`) PRIMA del pacchetto (`FOR UPDATE`), mai il contrario: la PUT
//     di C4 fa configurazione `FOR UPDATE` -> UPDATE dei pacchetti, un ordine inverso andrebbe in deadlock. La PUT
//     aspetta al massimo i pochi millisecondi di una prenotazione (finestre di lock corte, B7); nessun lock resta
//     aperto durante la chiamata al conservatore.
//   - CONFIGURAZIONE INVARIATA: alla prenotazione (sotto lock) il pacchetto deve combaciare con conservatore,
//     ambiente, archivio e tipo attivo della configurazione; subito prima di `versa()` si rilegge la configurazione e
//     si ricontrolla (compresa la classe documentale scritta nell'indice). Se e' cambiata non si versa: il pacchetto
//     torna `DA_VERSARE` e, se il cambio lo invalida, viene `ANNULLATO` col motivo di C4 (la preparazione, C5, crea
//     la versione successiva). Anche il ritorno a `DA_VERSARE` dopo un TRANSITORIO ricontrolla la configurazione sotto
//     lock: altrimenti un pacchetto che la PUT ha saltato (era `IN_VERSAMENTO`) resterebbe in attesa per sempre.
//   - `registro.trova()` a ogni giro e a ogni pacchetto: il `fake` resta rifiutato in produzione anche su righe vecchie.
//   - ERRORI SOLO DOPO `IN_VERSAMENTO`: `DA_VERSARE` non ha transizioni verso `ERRORE_VERSAMENTO`/`RIFIUTATO`, quindi
//     ogni errore (classe mancante, sorgente alterata, tentativi esauriti) si registra dopo la prenotazione.
//   - FIR SUPERATO (B5, senza migration): un pacchetto FIR non si prenota se esiste un pacchetto piu' recente VIVO
//     dello stesso formulario (altra versione dell'xFIR). Resta `DA_VERSARE` senza eventi: vedi il report per C7/C8.
//   - DATA DI INIZIO (D3, B7 di C4): non si prenota un pacchetto il cui periodo finisce prima di `data_inizio`, ne'
//     alcun pacchetto con `data_inizio` assente.
//
// Ogni UPDATE di esito e' condizionato allo stato di partenza (`AND stato = 'IN_VERSAMENTO'`): se un altro processo
// ha gia' mosso la riga, questo non la sovrascrive. Nei log solo id e conteggi: mai XML, indice, credenziali ne'
// messaggi del conservatore.
import { Injectable, Logger } from '@nestjs/common'
import {
  type MotivoAnnullamento,
  type TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'
import { prossimoTentativo } from '../../domain/conservazione/backoff'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { impostaTimeoutLock, OPZIONI_TRANSAZIONE_SCRITTURA } from '../listino/lock-listino'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import {
  ConfigurazioneConservazioneService,
  ripulisciDettaglio,
} from './configurazione-conservazione.service'
import type {
  Conservatore,
  ContestoConservatore,
  DocumentoDaVersare,
  EsitoVersamento,
  PacchettoDaVersare,
} from './conservatore.port'
import { ConservatoreNonDisponibileError, RegistroConservatori } from './registro-conservatori'
import { ricostruisciDocumenti, SorgenteAlteraError } from './ricostruisci-documenti'
import type { Tx } from './sorgenti/sorgente'

/** `IN_VERSAMENTO` fermo da piu' di cosi' e' considerato interrotto (piano §4.4). */
export const SOGLIA_STALLO_VERSAMENTO_MS = 15 * 60_000
/** Pacchetti versati al massimo per azienda e per giro: ognuno e' una chiamata esterna, il giro gira ogni minuto. */
export const LIMITE_VERSAMENTI_PER_GIRO = 10
/**
 * Tetto di durata di `versa()` (predefinito 120 s, modificabile per istanza con `timeoutVersamentoMs`). Deve restare
 * ben sotto la soglia di stallo: oltre, l'esito e' INCERTO (non si sa se i documenti sono arrivati), mai un ritentativo.
 */
export const TIMEOUT_VERSAMENTO_PREDEFINITO_MS = 120_000
/** Tetto all'attesa chiesta dal conservatore (`ritentaDopoMs`): un valore assurdo non rinvia un pacchetto di anni. */
export const ATTESA_MASSIMA_CONSERVATORE_MS = 24 * 60 * 60_000
const LUNGHEZZA_MASSIMA_ID_VERSAMENTO = 200

/**
 * Toglie dal testo di un conservatore i dati personali piu' comuni (codici fiscali, partite IVA/numeri di 11 cifre,
 * email): `ultimo_errore_messaggio` e gli eventi non devono contenerne (§4.3). Poi tronca a 300 caratteri.
 */
export function mascheraDatiPersonali(testo: string): string {
  return testo
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***')
    .replace(/\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gi, '***')
    .replace(/\b\d{11}\b/g, '***')
    .slice(0, 300)
}

export interface EsitoGiroVersamento {
  stalli: number
  versati: number
  rifiutati: number
  /** Fallimenti transitori rimandati con backoff. */
  ritentati: number
  incerti: number
  /** Passati a `ERRORE_VERSAMENTO` (sorgente alterata, classe mancante, tentativi esauriti). */
  falliti: number
  /** Annullati perche' la configurazione e' cambiata dopo la prenotazione. */
  annullati: number
  /** Tornati `DA_VERSARE` senza versare (configurazione spenta o guasto nostro prima dell'invio). */
  rilasciati: number
  /** Eccezioni inattese: il pacchetto resta `IN_VERSAMENTO` e diventa `INCERTO` allo stallo. */
  errori: number
}

export interface PacchettoValutato {
  tipo: TipoDocumentoConservazione
  conservatore: string
  ambiente: string
  idArchivio: string
  /** Classe documentale scritta nei metadati dell'indice alla preparazione. */
  classeDocumentale: string | null
}

export interface ConfigurazioneValutata {
  conservatore: string
  ambiente: string
  idArchivio: string
  tipiAttivi: readonly string[]
  classiDocumentali: Readonly<Record<string, string>>
  versamentoAttivo: boolean
  verificata: boolean
}

export type ValutazioneConfigurazione =
  | { esito: 'OK' }
  /** La configurazione e' cambiata in modo che invalida il pacchetto: stessi motivi della PUT di C4. */
  | { esito: 'ANNULLA'; motivo: MotivoAnnullamento }
  /** Nessuna classe documentale per il tipo: errore del pacchetto (`CLASSE_NON_CONFIGURATA`), non annullo. */
  | { esito: 'CLASSE_MANCANTE' }
  /** Il contenuto e' invariato ma il versamento e' spento o non verificato: si aspetta. */
  | { esito: 'ATTENDI'; motivo: 'VERSAMENTO_NON_ATTIVO' | 'NON_VERIFICATA' }

/**
 * La configurazione e' invariata rispetto alla preparazione del pacchetto? Funzione pura, stessa precedenza di
 * C4: conservatore, ambiente, archivio, tipo disattivato, classe cambiata.
 */
export function valutaConfigurazione(
  p: PacchettoValutato,
  c: ConfigurazioneValutata
): ValutazioneConfigurazione {
  if (p.conservatore !== c.conservatore) return { esito: 'ANNULLA', motivo: 'CAMBIO_CONSERVATORE' }
  if (p.ambiente !== c.ambiente) return { esito: 'ANNULLA', motivo: 'CAMBIO_AMBIENTE' }
  if (p.idArchivio !== c.idArchivio) return { esito: 'ANNULLA', motivo: 'CAMBIO_ARCHIVIO' }
  if (!c.tipiAttivi.includes(p.tipo)) return { esito: 'ANNULLA', motivo: 'TIPO_DISATTIVATO' }
  const classe = (c.classiDocumentali[p.tipo] ?? '').trim()
  if (classe === '') return { esito: 'CLASSE_MANCANTE' }
  if (p.classeDocumentale !== null && p.classeDocumentale !== classe) {
    return { esito: 'ANNULLA', motivo: 'CAMBIO_CLASSE' }
  }
  if (!c.versamentoAttivo) return { esito: 'ATTENDI', motivo: 'VERSAMENTO_NON_ATTIVO' }
  if (!c.verificata) return { esito: 'ATTENDI', motivo: 'NON_VERIFICATA' }
  return { esito: 'OK' }
}

interface PacchettoPrenotato {
  id: string
  tipo: TipoDocumentoConservazione
  conservatore: string
  ambiente: string
  idArchivio: string
  tentativi: number
}

interface RigaConfigurazioneBloccata {
  conservatore: string
  ambiente: string
  id_archivio: string
  tipi_attivi: string[]
  classi_documentali: Record<string, string> | null
  versamento_attivo: boolean
  verificata_il: Date | null
  data_inizio: string | null
}

type StatoEsito = 'VERSATO' | 'RIFIUTATO' | 'ERRORE_VERSAMENTO' | 'INCERTO'
type TipoEventoEsito = 'VERSATO' | 'RIFIUTATO' | 'ERRORE' | 'INCERTO' | 'SORGENTE_ALTERATA'

const vuoto = (): EsitoGiroVersamento => ({
  stalli: 0,
  versati: 0,
  rifiutati: 0,
  ritentati: 0,
  incerti: 0,
  falliti: 0,
  annullati: 0,
  rilasciati: 0,
  errori: 0,
})

const comeClassi = (v: unknown): Record<string, string> => {
  const r: Record<string, string> = {}
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') r[k] = x
  }
  return r
}

@Injectable()
export class ElaboraVersamentoService {
  private readonly logger = new Logger(ElaboraVersamentoService.name)
  /** Tetto di durata di `versa()`: sostituibile (test, configurazione). */
  timeoutVersamentoMs = TIMEOUT_VERSAMENTO_PREDEFINITO_MS

  constructor(
    private readonly prisma: PrismaService,
    private readonly configurazione: ConfigurazioneConservazioneService,
    private readonly registro: RegistroConservatori
  ) {}

  /**
   * Un giro per l'azienda. `versamenti = false` (interruttore globale spento) salta solo il punto 2.
   * Le eccezioni di un singolo pacchetto non fermano gli altri.
   */
  async giroAzienda(
    tenantId: string,
    ora: Date | (() => Date),
    opzioni: { versamenti: boolean }
  ): Promise<EsitoGiroVersamento> {
    // L'orologio si rilegge a ogni pacchetto: un giro lungo non deve scrivere prenotazioni e attese «vecchie».
    const quando = typeof ora === 'function' ? ora : () => ora
    const esito = vuoto()
    esito.stalli = await this.segnaStalli(tenantId, quando())
    if (!opzioni.versamenti) return esito

    // Lettura di inizio giro (credenziali decifrate solo qui e in `versaUno`, mai loggate).
    const config = await this.configurazione.leggiPerVersamento(tenantId)
    if (!config || !config.versamentoAttivo || !config.verificata) return esito
    try {
      this.registro.trova(config.conservatore)
    } catch (e) {
      if (e instanceof ConservatoreNonDisponibileError) {
        this.logger.warn(`Conservatore non disponibile per l'azienda ${tenantId}: giro saltato`)
        return esito
      }
      throw e
    }

    for (let i = 0; i < LIMITE_VERSAMENTI_PER_GIRO; i++) {
      const p = await this.prenota(tenantId, quando())
      if (!p) break
      try {
        await this.versaUno(tenantId, p, quando, esito)
      } catch (e) {
        esito.errori++
        // Il pacchetto resta `IN_VERSAMENTO` (e diventa `INCERTO` allo stallo): l'invio potrebbe essere partito.
        this.logger.error(
          `Versamento fallito per il pacchetto ${p.id} (azienda ${tenantId}): ${
            e instanceof Error ? e.name : 'errore'
          }`
        )
      }
    }
    return esito
  }

  // ---------------------------------------------------------------------------------------------

  private async nelleTransazioni<R>(tenantId: string, fn: (tx: Tx) => Promise<R>): Promise<R> {
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$transaction(async tx => {
          await impostaTimeoutLock(tx)
          return await fn(tx)
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
    )
  }

  /** Pubblico: il job lo chiama anche per le aziende senza modulo o abbonamento (pacchetti rimasti a meta'). */
  async segnaStalli(tenantId: string, ora: Date): Promise<number> {
    const soglia = new Date(ora.getTime() - SOGLIA_STALLO_VERSAMENTO_MS)
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH fermi AS (
            UPDATE pacchetti_conservazione
            SET stato = 'INCERTO', versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE tenant_id = ${tenantId}::uuid AND stato = 'IN_VERSAMENTO'
              AND prenotato_il < ${soglia}::timestamptz
            RETURNING id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, 'INCERTO', 'IN_VERSAMENTO', 'INCERTO', 'STALLO',
                 'Versamento interrotto: non si sa se il conservatore ha ricevuto i documenti'
          FROM fermi`
    )
  }

  /**
   * Prenota UN pacchetto `DA_VERSARE` scaduto. Un'unica transazione breve: configurazione `FOR SHARE` (ordine dei lock,
   * vedi l'intestazione), poi la riga del pacchetto `FOR UPDATE SKIP LOCKED`, poi `IN_VERSAMENTO` + evento. Il commit
   * precede la chiamata al conservatore.
   */
  private async prenota(tenantId: string, ora: Date): Promise<PacchettoPrenotato | null> {
    return await this.nelleTransazioni(tenantId, async tx => {
      const [c] = await tx.$queryRaw<RigaConfigurazioneBloccata[]>`
        SELECT conservatore, ambiente, id_archivio, tipi_attivi, classi_documentali, versamento_attivo,
               verificata_il, to_char(data_inizio, 'YYYY-MM-DD') AS data_inizio
        FROM configurazioni_conservazione
        WHERE tenant_id = ${tenantId}::uuid
        FOR SHARE`
      if (!c || !c.versamento_attivo || c.verificata_il === null || c.data_inizio === null)
        return null

      const righe = await tx.$queryRaw<PacchettoPrenotato[]>`
        WITH candidato AS (
          SELECT p.id
          FROM pacchetti_conservazione p
          WHERE p.tenant_id = ${tenantId}::uuid AND p.stato = 'DA_VERSARE'
            AND (p.prossimo_tentativo_il IS NULL OR p.prossimo_tentativo_il <= ${ora}::timestamptz)
            AND p.conservatore = ${c.conservatore} AND p.ambiente = ${c.ambiente}
            AND p.id_archivio = ${c.id_archivio}
            AND p.tipo_documento::text = ANY(${c.tipi_attivi}::text[])
            AND p.periodo_a >= ${c.data_inizio}::date
            -- Un pacchetto incompleto (il trigger rifiuterebbe la prenotazione) non deve bloccare gli altri.
            AND (SELECT count(*) FROM documenti_pacchetto_conservazione d
                 WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id) = p.numero_documenti
            -- B5/M2: un FIR con un pacchetto PIU' RECENTE dello stesso formulario e dello stesso ambiente, in
            -- qualunque stato tranne ANNULLATO, e' superato e non si versa mai (nemmeno se il nuovo e' RIFIUTATO:
            -- per rifarlo c'e' «Riprova», che crea una versione ancora piu' recente). Il prefisso e' la chiave senza
            -- l'ultimo segmento (id dell'xFIR), a prescindere da quanti ':' contenga.
            AND NOT (p.tipo_documento = 'FIR' AND EXISTS (
              SELECT 1 FROM pacchetti_conservazione n
              WHERE n.tenant_id = p.tenant_id AND n.tipo_documento = 'FIR' AND n.id <> p.id
                AND n.ambiente = p.ambiente AND n.stato <> 'ANNULLATO'
                AND (n.created_at, n.id) > (p.created_at, p.id)
                AND starts_with(n.chiave_naturale, regexp_replace(p.chiave_naturale, '[^:]*$', ''))))
          ORDER BY p.scadenza_versamento NULLS LAST, p.created_at, p.id
          FOR UPDATE OF p SKIP LOCKED
          LIMIT 1)
        UPDATE pacchetti_conservazione p
        SET stato = 'IN_VERSAMENTO', prenotato_il = ${ora}::timestamptz, prossimo_tentativo_il = NULL,
            versione_riga = p.versione_riga + 1, updated_at = ${ora}::timestamptz
        FROM candidato
        WHERE p.id = candidato.id AND p.tenant_id = ${tenantId}::uuid AND p.stato = 'DA_VERSARE'
        RETURNING p.id::text AS id, p.tipo_documento::text AS tipo, p.conservatore, p.ambiente,
                  p.id_archivio AS "idArchivio", p.tentativi::int AS tentativi`
      const p = righe[0]
      if (!p) return null
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, stato_da, stato_a)
        VALUES (${tenantId}::uuid, ${p.id}::uuid, 'PRENOTATO', 'DA_VERSARE', 'IN_VERSAMENTO')`
      return p
    })
  }

  private async versaUno(
    tenantId: string,
    p: PacchettoPrenotato,
    quando: () => Date,
    esito: EsitoGiroVersamento
  ): Promise<void> {
    // Fino a `versa()` nulla e' partito: un guasto nostro riporta il pacchetto a `DA_VERSARE` (con backoff).
    let conservatore: Conservatore
    let dati: PacchettoDaVersare
    let credenzialiNote: Record<string, string | undefined> = {}
    let contesto: ContestoConservatore
    try {
      const letto = await this.leggiPacchetto(tenantId, p.id)
      if (!letto) {
        esito.rilasciati += await this.rilascia(tenantId, p, quando(), 'PACCHETTO_NON_LETTO')
        return
      }
      // M3: i byte si rileggono PRIMA del controllo della configurazione, che sta subito prima di `versa()`: la
      // finestra in cui la PUT di C4 (che salta i pacchetti IN_VERSAMENTO) puo' cambiare archivio o ambiente e'
      // quella fra il controllo e la chiamata, cioe' pochi millisecondi. Non si tiene un lock durante `versa()`.
      let documenti: DocumentoDaVersare[]
      try {
        documenti = await this.nelleTransazioniLettura(tenantId, tx =>
          ricostruisciDocumenti(tx, tenantId, p.id)
        )
      } catch (e) {
        if (e instanceof SorgenteAlteraError) {
          if (
            await this.chiudi(tenantId, p, quando(), 'ERRORE_VERSAMENTO', 'SORGENTE_ALTERATA', {
              codice: 'SORGENTE_ALTERATA',
              messaggio:
                e.motivo === 'MANCANTE' ? 'Sorgente non piu leggibile' : 'Impronta diversa',
              tentativi: p.tentativi,
            })
          ) {
            esito.falliti++
          }
          return
        }
        throw e
      }
      // Controllo "configurazione invariata" subito prima di versare (lettura fresca, credenziali comprese).
      const fresca = await this.configurazione.leggiPerVersamento(tenantId)
      if (!fresca) {
        esito.rilasciati += await this.rilascia(tenantId, p, quando(), 'CONFIGURAZIONE_NON_LETTA')
        return
      }
      const verdetto = valutaConfigurazione(
        {
          tipo: p.tipo,
          // L'ambiente e' quello del PACCHETTO (colonna del pacchetto), confrontato con quello attuale della configurazione.
          conservatore: p.conservatore,
          ambiente: p.ambiente,
          idArchivio: p.idArchivio,
          classeDocumentale: letto.classe,
        },
        {
          conservatore: fresca.conservatore,
          ambiente: fresca.contesto.ambiente,
          idArchivio: fresca.contesto.idArchivio,
          tipiAttivi: fresca.tipiAttivi,
          classiDocumentali: fresca.classiDocumentali,
          versamentoAttivo: fresca.versamentoAttivo,
          verificata: fresca.verificata,
        }
      )
      if (verdetto.esito === 'ANNULLA') {
        const r = await this.riponi(
          tenantId,
          p,
          quando(),
          { tipo: 'ERRORE', codice: 'CONFIGURAZIONE_CAMBIATA' },
          p.tentativi,
          null
        )
        if (r === 'ANNULLATO') esito.annullati++
        else if (r === 'RIPOSTO') esito.rilasciati++
        return
      }
      if (verdetto.esito === 'ATTENDI') {
        esito.rilasciati += await this.rilascia(tenantId, p, quando(), verdetto.motivo)
        return
      }
      if (verdetto.esito === 'CLASSE_MANCANTE') {
        if (
          await this.chiudi(tenantId, p, quando(), 'ERRORE_VERSAMENTO', 'ERRORE', {
            codice: 'CLASSE_NON_CONFIGURATA',
            messaggio: 'Nessuna classe documentale configurata per il tipo di documento',
            tentativi: p.tentativi,
          })
        ) {
          esito.falliti++
        }
        return
      }
      // Il registro rifiuta il fake in produzione anche su pacchetti preparati prima.
      conservatore = this.registro.trova(fresca.conservatore)
      credenzialiNote = fresca.contesto.credenziali
      contesto = fresca.contesto
      dati = {
        chiaveIdempotenza: p.id,
        tipoDocumento: p.tipo,
        classeDocumentale: (fresca.classiDocumentali[p.tipo] ?? '').trim(),
        indice: letto.indice,
        indiceSha256: letto.indiceSha256,
        documenti,
      }
    } catch (e) {
      const codice =
        e instanceof ConservatoreNonDisponibileError
          ? 'CONSERVATORE_NON_DISPONIBILE'
          : 'PRE_INVIO_FALLITO'
      if (codice === 'PRE_INVIO_FALLITO') {
        esito.errori++
        this.logger.error(
          `Preparazione del versamento fallita per il pacchetto ${p.id} (azienda ${tenantId}): ${
            e instanceof Error ? e.name : 'errore'
          }`
        )
      }
      // B3: i guasti ripetuti seguono lo stesso backoff dei transitori e finiscono in ERRORE_VERSAMENTO.
      const fallimenti = p.tentativi + 1
      const attesa = prossimoTentativo(fallimenti)
      if (attesa.esaurito) {
        if (
          await this.chiudi(tenantId, p, quando(), 'ERRORE_VERSAMENTO', 'ERRORE', {
            codice,
            messaggio: 'Guasto ripetuto prima dell invio: nessun documento e stato inviato',
            tentativi: fallimenti,
          })
        ) {
          esito.falliti++
        }
        return
      }
      const r = await this.riponi(
        tenantId,
        p,
        quando(),
        { tipo: 'ERRORE', codice },
        fallimenti,
        new Date(quando().getTime() + attesa.ritardoMs)
      )
      if (r === 'ANNULLATO') esito.annullati++
      else if (r === 'RIPOSTO') esito.rilasciati++
      return
    }

    let risposta: EsitoVersamento | 'TIMEOUT'
    try {
      risposta = await this.versaConTetto(conservatore, contesto, dati)
    } catch {
      // Eccezione dell'adattatore: non si sa se i documenti sono partiti. Mai assumere «non inviato».
      risposta = { tipo: 'INCERTO' }
    }
    const ora = quando()

    if (risposta === 'TIMEOUT') {
      this.logger.warn(
        `Versamento del pacchetto ${p.id} (azienda ${tenantId}) senza risposta entro ${this.timeoutVersamentoMs} ms: esito incerto`
      )
      if (
        await this.chiudi(tenantId, p, ora, 'INCERTO', 'INCERTO', {
          codice: 'TIMEOUT_VERSAMENTO',
          tentativi: p.tentativi,
        })
      ) {
        esito.incerti++
      }
      return
    }
    switch (risposta.tipo) {
      case 'ACCETTATO': {
        const id = typeof risposta.idVersamento === 'string' ? risposta.idVersamento.trim() : ''
        if (id === '' || id.length > LUNGHEZZA_MASSIMA_ID_VERSAMENTO) {
          // Un id inutilizzabile romperebbe `stato()` di C8: si tratta come INCERTO (`cerca()` per chiave lo ritrovera').
          if (
            await this.chiudi(tenantId, p, ora, 'INCERTO', 'INCERTO', {
              codice: 'ID_VERSAMENTO_NON_VALIDO',
              tentativi: p.tentativi,
            })
          ) {
            esito.incerti++
          }
          return
        }
        if (
          await this.chiudi(tenantId, p, ora, 'VERSATO', 'VERSATO', {
            idVersamento: id,
            tentativi: p.tentativi,
          })
        ) {
          esito.versati++
        }
        return
      }
      case 'RIFIUTATO':
        if (
          await this.chiudi(tenantId, p, ora, 'RIFIUTATO', 'RIFIUTATO', {
            codice: mascheraDatiPersonali(String(risposta.codice)).slice(0, 100),
            messaggio: mascheraDatiPersonali(
              ripulisciDettaglio(String(risposta.messaggio), credenzialiNote)
            ),
            tentativi: p.tentativi,
          })
        ) {
          esito.rifiutati++
        }
        return
      case 'INCERTO':
        if (
          await this.chiudi(tenantId, p, ora, 'INCERTO', 'INCERTO', {
            codice: 'ESITO_INCERTO',
            tentativi: p.tentativi,
          })
        ) {
          esito.incerti++
        }
        return
      case 'TRANSITORIO': {
        const fallimenti = p.tentativi + 1
        const codice = mascheraDatiPersonali(String(risposta.codice)).slice(0, 100)
        const richiesto = risposta.ritentaDopoMs
        const ritentaDopoMs =
          typeof richiesto === 'number' && Number.isFinite(richiesto) && richiesto > 0
            ? Math.min(richiesto, ATTESA_MASSIMA_CONSERVATORE_MS)
            : undefined
        const attesa = prossimoTentativo(fallimenti, ritentaDopoMs)
        if (attesa.esaurito) {
          if (
            await this.chiudi(tenantId, p, ora, 'ERRORE_VERSAMENTO', 'ERRORE', {
              codice: 'TENTATIVI_ESAURITI',
              messaggio: `Ultimo errore del conservatore: ${codice}`,
              tentativi: fallimenti,
            })
          ) {
            esito.falliti++
          }
          return
        }
        const r = await this.riponi(
          tenantId,
          p,
          ora,
          { tipo: 'TRANSITORIO', codice },
          fallimenti,
          new Date(ora.getTime() + attesa.ritardoMs)
        )
        if (r === 'ANNULLATO') esito.annullati++
        else if (r === 'RIPOSTO') esito.ritentati++
        return
      }
    }
  }

  /** `versa()` con un tetto di durata: allo scadere `'TIMEOUT'` (esito incerto), e la chiamata appesa si lascia andare. */
  private async versaConTetto(
    conservatore: Conservatore,
    contesto: ContestoConservatore,
    dati: PacchettoDaVersare
  ): Promise<EsitoVersamento | 'TIMEOUT'> {
    const chiamata = conservatore.versa(contesto, dati)
    chiamata.catch(() => undefined)
    let timer: NodeJS.Timeout | undefined
    const scaduto = new Promise<'TIMEOUT'>(risolvi => {
      timer = setTimeout(() => risolvi('TIMEOUT'), this.timeoutVersamentoMs)
    })
    try {
      return await Promise.race([chiamata, scaduto])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async nelleTransazioniLettura<R>(
    tenantId: string,
    fn: (tx: Tx) => Promise<R>
  ): Promise<R> {
    return await nelContestoTenant(
      tenantId,
      async () => await this.prisma.$transaction(fn, { timeout: 60_000, maxWait: 5_000 })
    )
  }

  /** Indice e classe documentale (scritta nei metadati alla preparazione) del pacchetto. */
  private async leggiPacchetto(
    tenantId: string,
    id: string
  ): Promise<{ indice: Buffer; indiceSha256: string; classe: string | null } | null> {
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$queryRaw<
          { indice: Uint8Array; indice_sha256: string; classe: string | null }[]
        >`
          SELECT p.indice, p.indice_sha256,
                 (SELECT d.metadati ->> 'classe_documentale'
                  FROM documenti_pacchetto_conservazione d
                  WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id
                  ORDER BY d.ordine LIMIT 1) AS classe
          FROM pacchetti_conservazione p
          WHERE p.id = ${id}::uuid AND p.tenant_id = ${tenantId}::uuid AND p.stato = 'IN_VERSAMENTO'`
    )
    const r = righe[0]
    return r
      ? { indice: Buffer.from(r.indice), indiceSha256: r.indice_sha256, classe: r.classe }
      : null
  }

  /**
   * Scrive l'esito finale di un pacchetto `IN_VERSAMENTO` (VERSATO, RIFIUTATO, ERRORE_VERSAMENTO, INCERTO) con il suo
   * evento, in un solo statement. `false` se un altro processo l'ha gia' mosso (stallo, concorrente): non si scrive nulla.
   */
  private async chiudi(
    tenantId: string,
    p: PacchettoPrenotato,
    ora: Date,
    a: StatoEsito,
    evento: TipoEventoEsito,
    d: { idVersamento?: string; codice?: string; messaggio?: string; tentativi: number }
  ): Promise<boolean> {
    const scritti = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH agg AS (
            UPDATE pacchetti_conservazione
            SET stato = ${a}::stato_pacchetto_conservazione,
                id_versamento = ${d.idVersamento ?? null},
                ultimo_errore_codice = ${d.codice ?? null},
                ultimo_errore_messaggio = ${d.messaggio ?? null},
                tentativi = ${d.tentativi}::int, prossimo_tentativo_il = NULL,
                versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'IN_VERSAMENTO'
            RETURNING id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, ${evento}, 'IN_VERSAMENTO',
                 ${a}::stato_pacchetto_conservazione, ${d.codice ?? null}, ${d.messaggio ?? null}
          FROM agg`
    )
    return scritti > 0
  }

  /** Rilascio senza aver versato e senza penalita': `IN_VERSAMENTO` -> `DA_VERSARE` con il suo evento. 1 se riposto. */
  private async rilascia(
    tenantId: string,
    p: PacchettoPrenotato,
    ora: Date,
    codice: string
  ): Promise<number> {
    const r = await this.riponi(tenantId, p, ora, { tipo: 'ERRORE', codice }, p.tentativi, null)
    return r === 'RIPOSTO' ? 1 : 0
  }

  /**
   * `IN_VERSAMENTO` -> `DA_VERSARE` (TRANSITORIO con backoff, o rilascio senza aver versato). Sotto lock sulla
   * configurazione (`FOR SHARE`, prima della riga: ordine dei lock) ricontrolla che sia ancora quella della
   * preparazione: se non lo e', il pacchetto viene subito `ANNULLATO` col motivo di C4, perche' la PUT lo aveva saltato
   * (era `IN_VERSAMENTO`) e nessuno lo annullerebbe piu'.
   */
  private async riponi(
    tenantId: string,
    p: PacchettoPrenotato,
    ora: Date,
    evento: { tipo: 'TRANSITORIO' | 'ERRORE'; codice: string },
    tentativi: number,
    prossimo: Date | null
  ): Promise<'RIPOSTO' | 'ANNULLATO' | 'PERSO'> {
    return await this.nelleTransazioni(tenantId, async tx => {
      const [c] = await tx.$queryRaw<RigaConfigurazioneBloccata[]>`
        SELECT conservatore, ambiente, id_archivio, tipi_attivi, classi_documentali, versamento_attivo,
               verificata_il, to_char(data_inizio, 'YYYY-MM-DD') AS data_inizio
        FROM configurazioni_conservazione
        WHERE tenant_id = ${tenantId}::uuid
        FOR SHARE`
      const [riga] = await tx.$queryRaw<{ stato: string; classe: string | null }[]>`
        SELECT p.stato::text AS stato,
               (SELECT d.metadati ->> 'classe_documentale' FROM documenti_pacchetto_conservazione d
                WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id ORDER BY d.ordine LIMIT 1) AS classe
        FROM pacchetti_conservazione p
        WHERE p.id = ${p.id}::uuid AND p.tenant_id = ${tenantId}::uuid
        FOR UPDATE`
      if (!riga || riga.stato !== 'IN_VERSAMENTO') return 'PERSO'

      const verdetto = c
        ? valutaConfigurazione(
            {
              tipo: p.tipo,
              conservatore: p.conservatore,
              ambiente: p.ambiente,
              idArchivio: p.idArchivio,
              classeDocumentale: riga.classe,
            },
            {
              conservatore: c.conservatore,
              ambiente: c.ambiente,
              idArchivio: c.id_archivio,
              tipiAttivi: c.tipi_attivi,
              classiDocumentali: comeClassi(c.classi_documentali),
              versamentoAttivo: c.versamento_attivo,
              verificata: c.verificata_il !== null,
            }
          )
        : null

      await tx.$executeRaw`
        UPDATE pacchetti_conservazione
        SET stato = 'DA_VERSARE', prossimo_tentativo_il = ${prossimo}::timestamptz,
            tentativi = ${tentativi}::int,
            ultimo_errore_codice = ${evento.codice},
            versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
        WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'IN_VERSAMENTO'`
      {
        await tx.$executeRaw`
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, creato_il)
          VALUES (${tenantId}::uuid, ${p.id}::uuid, ${evento.tipo}, 'IN_VERSAMENTO', 'DA_VERSARE', ${evento.codice}, clock_timestamp())`
      }
      if (verdetto?.esito !== 'ANNULLA') return 'RIPOSTO'
      await tx.$executeRaw`
        UPDATE pacchetti_conservazione
        SET stato = 'ANNULLATO', motivo_annullamento = ${verdetto.motivo}, prossimo_tentativo_il = NULL,
            versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
        WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'DA_VERSARE'`
      // `creato_il` e' TIMESTAMPTZ(3): due eventi della stessa transazione cadrebbero nello stesso millisecondo e la
      // cronologia (ordinata per `creato_il`) non avrebbe un ordine. L'annullo segue il rilascio di almeno 1 ms.
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione
          (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, creato_il)
        VALUES (${tenantId}::uuid, ${p.id}::uuid, 'ANNULLATO', 'DA_VERSARE', 'ANNULLATO', ${verdetto.motivo},
                'Configurazione cambiata dopo la preparazione: il pacchetto non e stato versato',
                clock_timestamp() + interval '2 milliseconds')`
      return 'ANNULLATO'
    })
  }
}
