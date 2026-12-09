// Riconciliazione dei versamenti di UNA azienda (C8, piano conservazione §4.4 e §4.7). La chiama il job
// `ConservazioneRiconciliazioneJob` azienda per azienda (ogni 15 minuti); i test la chiamano direttamente.
//
// Un giro fa, in quest'ordine:
//   1. FIR superati (B5 di C6): un pacchetto FIR `DA_VERSARE` (o `RIFIUTATO`/`ERRORE_VERSAMENTO`, se superato da un altro xFIR) che ha un pacchetto PIU' RECENTE dello stesso formulario
//      e dello stesso ambiente (in qualunque stato tranne `ANNULLATO`) non si versa mai (C6 lo salta alla prenotazione):
//      qui passa a `ANNULLATO` con motivo `SORGENTE_SUPERATA` ed evento. Non chiama il conservatore e non dipende dalla
//      configurazione.
//   1b. FATTURE «emesse a mano» poi passate dallo SDI (G10, decisione Q3): un pacchetto FATTURA `DA_VERSARE` che dichiara
//      il canale ESTERNO per una fattura che ha ormai una trasmissione SDI passa a `ANNULLATO` con motivo
//      `SORGENTE_SUPERATA` ed evento; la preparazione lo rifa' come SDI quando l'esito fiscale e' definitivo. Un pacchetto
//      gia' `VERSATO` o `CONSERVATO` NON si tocca qui: la preparazione ne versa la versione successiva con canale SDI.
//   2. `VERSATO`: `stato(id_versamento)`. `IN_ELABORAZIONE` = si aspetta; `PRESO_IN_CARICO` -> `CONSERVATO` con byte e
//      sha256 del rapporto, `preso_in_carico_il`, `rapporto_corrisponde` (impronte del rapporto contro quelle dei
//      documenti del pacchetto) ed evento `RAPPORTO_RICEVUTO` (+ `RAPPORTO_NON_CORRISPONDENTE` con le differenze, solo
//      tipo e nome file: mai contenuti); `RIFIUTATO` -> `RIFIUTATO` col codice del conservatore.
//   3. `INCERTO`: `cerca(chiave, impronta dell'indice)`. Trovato -> `VERSATO` (evento `TROVATO`); non trovato ->
//      `DA_VERSARE` (evento `NON_TROVATO`), e il giro di versamento lo rimanda con la STESSA chiave di idempotenza.
//      MARGINE DI SICUREZZA (R2-B2 di C6): dopo un `TIMEOUT_VERSAMENTO` la chiamata abbandonata puo' ancora arrivare al
//      conservatore; `cerca()` non si chiama prima di `MARGINE_INCERTO_MS` dall'ultimo tentativo (il piu' recente fra
//      la prenotazione e il passaggio a `INCERTO`), altrimenti un «non trovato» troppo presto porterebbe a un secondo
//      versamento di un documento che poi compare due volte.
//
// Gira anche con l'interruttore spento (`CONSERVAZIONE_VERSAMENTI_ATTIVI`) e con `versamento_attivo` falso: non versa
// nulla, chiude solo cio' che e' gia' partito. Non interroga con credenziali che non sono quelle del pacchetto: se
// conservatore, ambiente o archivio della configurazione corrente differiscono da quelli del pacchetto, il pacchetto si
// salta (`saltati`).
//
// Concorrenza: ogni UPDATE di esito e' condizionato allo stato di partenza (`AND stato = 'VERSATO'|'INCERTO'`) e
// l'evento nasce dallo stesso statement (CTE) solo se l'UPDATE ha scritto: due istanze scrivono un solo esito. Le
// chiamate al conservatore stanno FUORI da ogni transazione e hanno un tetto di durata. Un pacchetto che non si e'
// potuto interrogare (guasto, risposta malformata, ancora in elaborazione) riceve `prossimo_tentativo_il`, che qui fa da
// segno di rotazione: il giro dopo parte dagli altri e un pacchetto bloccato non ne affama nessuno. Nei log solo id e
// conteggi: mai XML, rapporto, credenziali ne' messaggi del conservatore.
import { Injectable, Logger } from '@nestjs/common'
import type { TipoDocumentoConservazione } from '../../domain/conservazione/codici'
import { sha256Hex, type DifferenzaImpronta } from '../../domain/conservazione/impronte'
import { valutaRapporto } from '../../domain/conservazione/rapporto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import {
  ConfigurazioneConservazioneService,
  ripulisciDettaglio,
} from './configurazione-conservazione.service'
import type {
  Conservatore,
  ContestoConservatore,
  CredenzialiConservatore,
  RapportoVersamento,
  StatoVersamentoRemoto,
} from './conservatore.port'
import { mascheraDatiPersonali, valutaConfigurazione } from './elabora-versamento.service'
import { impostaTimeoutLock, OPZIONI_TRANSAZIONE_SCRITTURA } from '../listino/lock-listino'
import { ConservatoreNonDisponibileError, RegistroConservatori } from './registro-conservatori'

/** Margine fra l'ultimo tentativo di versamento e la prima `cerca()` su un pacchetto `INCERTO` (R2-B2). */
export const MARGINE_INCERTO_MS = 10 * 60_000
/** Dopo un guasto o una risposta inutilizzabile il pacchetto non si richiama per questo tempo. */
export const PAUSA_DOPO_ERRORE_MS = 15 * 60_000
/** Pacchetti interrogati al massimo per tipo e per azienda e per giro: ognuno e' una chiamata esterna. */
export const LIMITE_RICONCILIAZIONI_PER_GIRO = 50
/** Tetto di durata di `stato()` e di `cerca()`. */
export const TIMEOUT_CONSERVATORE_PREDEFINITO_MS = 60_000
const LUNGHEZZA_MASSIMA_ID_VERSAMENTO = 200
/** Lascia posto al «(+N)» finale nei 500 caratteri del messaggio dell'evento. */
const LUNGHEZZA_MASSIMA_ELENCO = 480

export interface EsitoRiconciliazione {
  /**
   * Annullati con motivo `SORGENTE_SUPERATA`: FIR `DA_VERSARE`, `RIFIUTATO` o `ERRORE_VERSAMENTO` superati da un pacchetto
   * piu' recente, e fatture `DA_VERSARE` dichiarate ESTERNO e passate dallo SDI (si rifanno come SDI, G10).
   */
  superati: number
  /** `RIFIUTATO` o `ERRORE_VERSAMENTO` annullati perche' il tipo di documento non e' piu' attivo (`TIPO_DISATTIVATO`). */
  disattivati: number
  /** `VERSATO` ancora in elaborazione presso il conservatore. */
  ancoraInElaborazione: number
  /** `VERSATO` -> `CONSERVATO`. */
  conservati: number
  /** Fra i conservati: rapporto con impronte diverse da quelle dell'indice. */
  nonCorrispondenti: number
  /** `VERSATO` -> `RIFIUTATO`. */
  rifiutati: number
  /** `INCERTO` -> `VERSATO`. */
  trovati: number
  /** `INCERTO` -> `DA_VERSARE`. */
  nonTrovati: number
  /** `INCERTO` troppo recenti per `cerca()` (margine di sicurezza). */
  inAttesaMargine: number
  /** Pacchetti di un altro ambiente, conservatore o archivio rispetto alla configurazione: non interrogati. */
  saltati: number
  /** Guasti del conservatore, risposte inutilizzabili, eccezioni inattese. */
  errori: number
}

const vuoto = (): EsitoRiconciliazione => ({
  superati: 0,
  disattivati: 0,
  ancoraInElaborazione: 0,
  conservati: 0,
  nonCorrispondenti: 0,
  rifiutati: 0,
  trovati: 0,
  nonTrovati: 0,
  inAttesaMargine: 0,
  saltati: 0,
  errori: 0,
})

interface RigaPacchettoRemoto {
  id: string
  conservatore: string
  ambiente: string
  id_archivio: string
  id_versamento: string | null
  indice_sha256: string
  /** Letta con la riga: gli UPDATE di esito la ricontrollano (ABA: la riga puo' aver fatto un giro intero nel frattempo). */
  versione_riga: number
}

interface RigaImpronta {
  pacchetto_id: string
  nome_file: string
  sha256: string
}

const comeClassi = (v: unknown): Record<string, string> => {
  const r: Record<string, string> = {}
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') r[k] = x
  }
  return r
}

const comeTesto = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Il rapporto restituito dal conservatore e' utilizzabile? (byte non vuoti, tipo, impronte come mappa di testi.) */
function rapportoValido(r: RapportoVersamento | undefined | null): r is RapportoVersamento {
  if (!r || !Buffer.isBuffer(r.file) || r.file.length === 0) return false
  if (typeof r.tipoMime !== 'string' || r.tipoMime.trim() === '' || r.tipoMime.length > 100) {
    return false
  }
  if (typeof r.firmato !== 'boolean') return false
  if (r.impronte === null || typeof r.impronte !== 'object' || Array.isArray(r.impronte)) {
    return false
  }
  return Object.values(r.impronte).every(v => typeof v === 'string')
}

/** Elenco delle differenze per l'evento: solo tipo e nome file, mai impronte o contenuti; al massimo 500 caratteri. */
function descriviDifferenze(differenze: readonly DifferenzaImpronta[]): string {
  // Il nome file di un documento IN_PIU e' testo del conservatore: mascherato e corto, come ogni suo messaggio.
  const voci = differenze.map(d => `${d.tipo}:${mascheraDatiPersonali(d.nomeFile).slice(0, 120)}`)
  let testo = ''
  let inclusi = 0
  for (const voce of voci) {
    const candidato = inclusi === 0 ? voce : `${testo}, ${voce}`
    if (candidato.length > LUNGHEZZA_MASSIMA_ELENCO) break
    testo = candidato
    inclusi++
  }
  const resto = voci.length - inclusi
  return (resto > 0 ? `${testo} (+${resto})` : testo).trim().slice(0, 500)
}

@Injectable()
export class RiconciliaVersamentiService {
  private readonly logger = new Logger(RiconciliaVersamentiService.name)
  /** Tetto di durata di `stato()` e `cerca()`: sostituibile (test, configurazione). */
  timeoutConservatoreMs = TIMEOUT_CONSERVATORE_PREDEFINITO_MS
  /** Pacchetti interrogati per tipo e per giro: sostituibile (test). */
  limitePerGiro = LIMITE_RICONCILIAZIONI_PER_GIRO

  constructor(
    private readonly prisma: PrismaService,
    private readonly configurazione: ConfigurazioneConservazioneService,
    private readonly registro: RegistroConservatori
  ) {}

  /** Un giro per l'azienda. Le eccezioni di un singolo pacchetto non fermano gli altri. */
  async giroAzienda(tenantId: string, ora: Date | (() => Date)): Promise<EsitoRiconciliazione> {
    const quando = typeof ora === 'function' ? ora : () => ora
    const esito = vuoto()

    // Ogni passo di annullo e' isolato: un guasto (o una riga che un vincolo rifiuta) non deve fermare la
    // riconciliazione dei VERSATO e degli INCERTO dell'azienda, che si ripeterebbe a ogni giro (G10, review).
    esito.superati =
      (await this.passoIsolato(esito, tenantId, 'annullaSuperati', () =>
        this.annullaSuperati(tenantId, quando())
      )) +
      (await this.passoIsolato(esito, tenantId, 'annullaFattureEsternoSuperate', () =>
        this.annullaFattureEsternoSuperate(tenantId, quando())
      ))

    const config = await this.configurazione.leggiPerVersamento(tenantId)
    if (!config) return esito
    esito.disattivati = await this.passoIsolato(esito, tenantId, 'annullaTipiDisattivati', () =>
      this.annullaTipiDisattivati(tenantId, config.contesto.ambiente, config.tipiAttivi, quando())
    )
    let conservatore: Conservatore
    try {
      conservatore = this.registro.trova(config.conservatore)
    } catch (e) {
      if (e instanceof ConservatoreNonDisponibileError) {
        this.logger.warn(`Conservatore non disponibile per l'azienda ${tenantId}: giro saltato`)
        return esito
      }
      throw e
    }
    const credenziali = config.contesto.credenziali
    const corrente = {
      conservatore: config.conservatore as string,
      ambiente: config.contesto.ambiente as string,
      idArchivio: config.contesto.idArchivio,
    }

    // Prima i VERSATO e poi gli INCERTO: un pacchetto appena ritrovato non si interroga due volte nello stesso giro.
    await this.riconciliaVersati(tenantId, conservatore, corrente, credenziali, quando, esito)
    await this.riconciliaIncerti(tenantId, conservatore, corrente, credenziali, quando, esito)
    return esito
  }

  /** Esegue un passo di annullo; se fallisce conta un errore, lo registra (solo azienda e passo) e prosegue. */
  private async passoIsolato(
    esito: EsitoRiconciliazione,
    tenantId: string,
    nome: string,
    passo: () => Promise<number>
  ): Promise<number> {
    try {
      return await passo()
    } catch (errore: unknown) {
      esito.errori++
      this.logger.error(
        `Riconciliazione conservazione, passo ${nome} fallito per l'azienda ${tenantId}: ${errore instanceof Error ? errore.message : 'errore'}`
      )
      // Oltre al log, l'errore deve arrivare a Bugsink come per gli altri errori dei job.
      segnalaErroreJob(`riconciliazioneConservazione.${nome}`, errore, { tenantId })
      return 0
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 1. FIR superati

  /**
   * Annulla i FIR `DA_VERSARE` superati. Stesso predicato della prenotazione di C6 (che li salta): un pacchetto piu'
   * recente dello stesso formulario e dello stesso ambiente, in qualunque stato tranne `ANNULLATO`. `SKIP LOCKED`:
   * una riga che la PUT di C4 o il job di versamento stanno gia' scrivendo si lascia al giro dopo, senza attese
   * (nessun ciclo di lock con la PUT, che prende la configurazione e poi i pacchetti).
   */
  private async annullaSuperati(tenantId: string, ora: Date): Promise<number> {
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH superati AS (
            SELECT p.id, p.stato::text AS stato_da
            FROM pacchetti_conservazione p
            WHERE p.tenant_id = ${tenantId}::uuid AND p.stato IN ('DA_VERSARE', 'RIFIUTATO', 'ERRORE_VERSAMENTO')
              AND p.tipo_documento = 'FIR'
              -- Una manomissione (ultimo errore SORGENTE_ALTERATA) non si chiude in automatico: la chiude un ADMIN.
              AND p.ultimo_errore_codice IS DISTINCT FROM 'SORGENTE_ALTERATA'
              AND EXISTS (
                SELECT 1 FROM pacchetti_conservazione n
                WHERE n.tenant_id = p.tenant_id AND n.tipo_documento = 'FIR' AND n.id <> p.id
                  AND n.ambiente = p.ambiente AND n.stato <> 'ANNULLATO'
                  AND (n.created_at, n.id) > (p.created_at, p.id)
                  AND starts_with(n.chiave_naturale, regexp_replace(p.chiave_naturale, '[^:]*$', ''))
                  -- Un RIFIUTATO o ERRORE_VERSAMENTO e' superato solo da un altro xFIR (chiave diversa): la sua versione successiva
                  -- (Riprova, stessa chiave) lo ha gia' sostituito e lo lascia com'e'.
                  AND (p.stato = 'DA_VERSARE' OR n.chiave_naturale <> p.chiave_naturale))
            ORDER BY p.created_at, p.id
            FOR UPDATE OF p SKIP LOCKED),
          annullati AS (
            UPDATE pacchetti_conservazione p
            SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_SUPERATA', prossimo_tentativo_il = NULL,
                versione_riga = p.versione_riga + 1, updated_at = ${ora}::timestamptz
            FROM superati
            WHERE p.id = superati.id AND p.tenant_id = ${tenantId}::uuid AND p.stato::text = superati.stato_da
            RETURNING p.id, superati.stato_da)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, 'ANNULLATO', stato_da::stato_pacchetto_conservazione, 'ANNULLATO',
                 'SORGENTE_SUPERATA',
                 'Superato da un pacchetto piu recente dello stesso formulario: non si versa'
          FROM annullati`
    )
  }

  /**
   * G10 (Q3): un pacchetto FATTURA `DA_VERSARE` che dichiara il canale ESTERNO per una fattura con una trasmissione SDI
   * (di qualunque stato: il documento fiscale e' ormai quello dello SDI) non si versa: `ANNULLATO` `SORGENTE_SUPERATA`,
   * senza chiamare il conservatore e senza dipendere dalla configurazione. Se l'esito non e' ancora definitivo la
   * preparazione aspetta; a esito definitivo ne crea uno nuovo (versione successiva, canale SDI). `SKIP LOCKED` e UPDATE
   * condizionato allo stato come per i FIR superati: un pacchetto che il versamento sta prenotando si lascia al giro dopo
   * (e, se arriva a `VERSATO`, lo sostituisce la preparazione).
   */
  private async annullaFattureEsternoSuperate(tenantId: string, ora: Date): Promise<number> {
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH superati AS (
            SELECT p.id
            FROM pacchetti_conservazione p
            WHERE p.tenant_id = ${tenantId}::uuid AND p.stato = 'DA_VERSARE' AND p.tipo_documento = 'FATTURA'
              AND EXISTS (
                SELECT 1 FROM documenti_pacchetto_conservazione d
                WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id
                  AND d.sorgente_tabella = 'documenti_fattura' AND d.metadati ->> 'canale' = 'ESTERNO'
                  AND EXISTS (
                    SELECT 1 FROM trasmissioni_sdi t
                    WHERE t.tenant_id = d.tenant_id AND t.documento_id = d.sorgente_id AND t.direzione::text = 'EMESSA'))
            ORDER BY p.created_at, p.id
            FOR UPDATE OF p SKIP LOCKED),
          annullati AS (
            UPDATE pacchetti_conservazione p
            SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_SUPERATA', prossimo_tentativo_il = NULL,
                versione_riga = p.versione_riga + 1, updated_at = ${ora}::timestamptz
            FROM superati
            WHERE p.id = superati.id AND p.tenant_id = ${tenantId}::uuid AND p.stato = 'DA_VERSARE'
            RETURNING p.id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, 'ANNULLATO', 'DA_VERSARE', 'ANNULLATO', 'SORGENTE_SUPERATA',
                 'La fattura e passata dallo SDI: il pacchetto emessa a mano non si versa, si rifa con il canale SDI'
          FROM annullati`
    )
  }

  /**
   * `RIFIUTATO` o `ERRORE_VERSAMENTO` di un tipo non piu' attivo -> `ANNULLATO` `TIPO_DISATTIVATO` (nell'ambiente corrente): un pacchetto chiuso che
   * nessuno puo' piu' riprovare (`TIPO_NON_ATTIVO`) non resta un problema aperto per sempre. Estensione di D5.
   */
  private async annullaTipiDisattivati(
    tenantId: string,
    ambiente: string,
    tipiAttivi: readonly string[],
    ora: Date
  ): Promise<number> {
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH disattivati AS (
            SELECT p.id, p.stato::text AS stato_da
            FROM pacchetti_conservazione p
            WHERE p.tenant_id = ${tenantId}::uuid AND p.stato IN ('RIFIUTATO', 'ERRORE_VERSAMENTO') AND p.ambiente = ${ambiente}
              AND p.ultimo_errore_codice IS DISTINCT FROM 'SORGENTE_ALTERATA'
              AND NOT (p.tipo_documento::text = ANY(${[...tipiAttivi]}::text[]))
              -- Un pacchetto che ha gia' una versione successiva (per esempio la fattura ESTERNO sostituita da quella SDI) e'
              -- un capitolo chiuso: resta com'e' (il CHECK sostituito_check non ammette ANNULLATO su un marcato).
              AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                              WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)
            ORDER BY p.created_at, p.id
            FOR UPDATE OF p SKIP LOCKED),
          annullati AS (
            UPDATE pacchetti_conservazione p
            SET stato = 'ANNULLATO', motivo_annullamento = 'TIPO_DISATTIVATO', prossimo_tentativo_il = NULL,
                versione_riga = p.versione_riga + 1, updated_at = ${ora}::timestamptz
            FROM disattivati
            WHERE p.id = disattivati.id AND p.tenant_id = ${tenantId}::uuid AND p.stato::text = disattivati.stato_da
            RETURNING p.id, disattivati.stato_da)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, 'ANNULLATO', stato_da::stato_pacchetto_conservazione, 'ANNULLATO',
                 'TIPO_DISATTIVATO',
                 'Il tipo di documento non e piu attivo: il pacchetto chiuso non si riprova'
          FROM annullati`
    )
  }

  // ---------------------------------------------------------------------------------------------
  // 2. VERSATO -> CONSERVATO / RIFIUTATO

  private async riconciliaVersati(
    tenantId: string,
    conservatore: Conservatore,
    corrente: { conservatore: string; ambiente: string; idArchivio: string },
    credenziali: CredenzialiConservatore,
    quando: () => Date,
    esito: EsitoRiconciliazione
  ): Promise<void> {
    const ora = quando()
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$queryRaw<RigaPacchettoRemoto[]>`
          SELECT id::text AS id, conservatore, ambiente, id_archivio, id_versamento, indice_sha256,
                 versione_riga::int AS versione_riga
          FROM pacchetti_conservazione
          WHERE tenant_id = ${tenantId}::uuid AND stato = 'VERSATO'
            AND (prossimo_tentativo_il IS NULL OR prossimo_tentativo_il <= ${ora}::timestamptz)
          ORDER BY prossimo_tentativo_il NULLS FIRST, updated_at, id
          LIMIT ${this.limitePerGiro}::int`
    )
    if (righe.length === 0) return
    const interrogabili = righe.filter(r => this.compatibile(r, corrente, esito))
    if (interrogabili.length === 0) return

    // Impronte attese di tutti i pacchetti con UNA query (nessun N+1).
    const impronte = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$queryRaw<RigaImpronta[]>`
          SELECT pacchetto_id::text AS pacchetto_id, nome_file, sha256
          FROM documenti_pacchetto_conservazione
          WHERE tenant_id = ${tenantId}::uuid AND pacchetto_id = ANY(${interrogabili.map(r => r.id)}::uuid[])
          ORDER BY pacchetto_id, ordine`
    )
    const perPacchetto = new Map<string, { nomeFile: string; sha256: string }[]>()
    for (const i of impronte) {
      const lista = perPacchetto.get(i.pacchetto_id) ?? []
      lista.push({ nomeFile: i.nome_file, sha256: i.sha256 })
      perPacchetto.set(i.pacchetto_id, lista)
    }

    for (const p of interrogabili) {
      try {
        await this.riconciliaUnVersato(
          tenantId,
          conservatore,
          credenziali,
          p,
          perPacchetto.get(p.id) ?? [],
          quando,
          esito
        )
      } catch (e) {
        esito.errori++
        this.logger.error(
          `Riconciliazione fallita per il pacchetto ${p.id} (azienda ${tenantId}): ${
            e instanceof Error ? e.name : 'errore'
          }`
        )
        await this.mettiInPausa(tenantId, p.id, 'VERSATO', quando()).catch(() => undefined)
      }
    }
  }

  private async riconciliaUnVersato(
    tenantId: string,
    conservatore: Conservatore,
    credenziali: CredenzialiConservatore,
    p: RigaPacchettoRemoto,
    attese: { nomeFile: string; sha256: string }[],
    quando: () => Date,
    esito: EsitoRiconciliazione
  ): Promise<void> {
    const idVersamento = comeTesto(p.id_versamento).trim()
    if (idVersamento === '') throw new Error('id_versamento mancante')
    const remoto = await this.conTetto(() =>
      conservatore.stato(this.contesto(p, credenziali), idVersamento)
    )
    const ora = quando()
    switch ((remoto as StatoVersamentoRemoto | null | undefined)?.tipo) {
      case 'IN_ELABORAZIONE':
        esito.ancoraInElaborazione++
        await this.mettiInPausa(tenantId, p.id, 'VERSATO', ora, 0)
        return
      case 'PRESO_IN_CARICO': {
        const rapporto = (remoto as Extract<StatoVersamentoRemoto, { tipo: 'PRESO_IN_CARICO' }>)
          .rapporto
        if (!rapportoValido(rapporto)) throw new Error('rapporto inutilizzabile')
        const valutato = valutaRapporto(attese, rapporto.impronte)
        const presoIl =
          rapporto.presoInCaricoIl instanceof Date &&
          !Number.isNaN(rapporto.presoInCaricoIl.getTime())
            ? rapporto.presoInCaricoIl
            : ora
        const scritto = await this.scriviRapporto(tenantId, p, rapporto, presoIl, ora, valutato)
        if (scritto) {
          esito.conservati++
          if (!valutato.rapportoCorrisponde) esito.nonCorrispondenti++
        }
        return
      }
      case 'RIFIUTATO': {
        const r = remoto as Extract<StatoVersamentoRemoto, { tipo: 'RIFIUTATO' }>
        const codice = mascheraDatiPersonali(comeTesto(r.codice).trim()).slice(0, 100)
        const messaggio = mascheraDatiPersonali(
          ripulisciDettaglio(comeTesto(r.messaggio), credenziali)
        )
        const scritto = await this.rifiuta(
          tenantId,
          p,
          codice === '' ? 'RIFIUTATO_DAL_CONSERVATORE' : codice,
          messaggio,
          ora
        )
        if (scritto) esito.rifiutati++
        return
      }
      default:
        throw new Error('stato remoto inatteso')
    }
  }

  /** `VERSATO` -> `CONSERVATO` con il rapporto e gli eventi, in un solo statement condizionato allo stato. */
  private async scriviRapporto(
    tenantId: string,
    p: RigaPacchettoRemoto,
    rapporto: RapportoVersamento,
    presoIl: Date,
    ora: Date,
    valutato: ReturnType<typeof valutaRapporto>
  ): Promise<boolean> {
    const differenze = valutato.rapportoCorrisponde ? null : descriviDifferenze(valutato.differenze)
    const scritti = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH agg AS (
            UPDATE pacchetti_conservazione
            SET stato = 'CONSERVATO', rapporto = ${rapporto.file}, rapporto_sha256 = ${sha256Hex(rapporto.file)},
                rapporto_tipo_mime = ${rapporto.tipoMime.trim()}, rapporto_firmato = ${rapporto.firmato},
                preso_in_carico_il = ${presoIl}::timestamptz, rapporto_ricevuto_il = ${ora}::timestamptz,
                rapporto_corrisponde = ${valutato.rapportoCorrisponde}, prossimo_tentativo_il = NULL,
                versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'VERSATO'
              AND versione_riga = ${p.versione_riga}::int
            RETURNING id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, creato_il)
          SELECT ${tenantId}::uuid, id, e.tipo, 'VERSATO'::stato_pacchetto_conservazione,
                 'CONSERVATO'::stato_pacchetto_conservazione, e.codice, e.messaggio, clock_timestamp()
          FROM agg,
               LATERAL (VALUES
                 (1, 'RAPPORTO_RICEVUTO', NULL::text, NULL::text),
                 (2, 'RAPPORTO_NON_CORRISPONDENTE', 'IMPRONTE_DIVERSE', ${differenze}::text)
               ) AS e(n, tipo, codice, messaggio)
          WHERE e.tipo = 'RAPPORTO_RICEVUTO' OR ${!valutato.rapportoCorrisponde}::boolean
          ORDER BY e.n`
    )
    return scritti > 0
  }

  private async rifiuta(
    tenantId: string,
    p: RigaPacchettoRemoto,
    codice: string,
    messaggio: string,
    ora: Date
  ): Promise<boolean> {
    const scritti = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH agg AS (
            UPDATE pacchetti_conservazione
            SET stato = 'RIFIUTATO', ultimo_errore_codice = ${codice}, ultimo_errore_messaggio = ${messaggio},
                prossimo_tentativo_il = NULL, versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'VERSATO'
              AND versione_riga = ${p.versione_riga}::int
            RETURNING id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio)
          SELECT ${tenantId}::uuid, id, 'RIFIUTATO', 'VERSATO', 'RIFIUTATO', ${codice}, ${messaggio}
          FROM agg`
    )
    return scritti > 0
  }

  // ---------------------------------------------------------------------------------------------
  // 3. INCERTO -> VERSATO / DA_VERSARE

  private async riconciliaIncerti(
    tenantId: string,
    conservatore: Conservatore,
    corrente: { conservatore: string; ambiente: string; idArchivio: string },
    credenziali: CredenzialiConservatore,
    quando: () => Date,
    esito: EsitoRiconciliazione
  ): Promise<void> {
    const ora = quando()
    const soglia = new Date(ora.getTime() - MARGINE_INCERTO_MS)
    const [{ n: inAttesa }] = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n
          FROM pacchetti_conservazione
          WHERE tenant_id = ${tenantId}::uuid AND stato = 'INCERTO'
            AND GREATEST(prenotato_il, updated_at) > ${soglia}::timestamptz`
    )
    esito.inAttesaMargine = inAttesa
    const righe = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$queryRaw<RigaPacchettoRemoto[]>`
          SELECT id::text AS id, conservatore, ambiente, id_archivio, id_versamento, indice_sha256,
                 versione_riga::int AS versione_riga
          FROM pacchetti_conservazione
          WHERE tenant_id = ${tenantId}::uuid AND stato = 'INCERTO'
            AND GREATEST(prenotato_il, updated_at) <= ${soglia}::timestamptz
            AND (prossimo_tentativo_il IS NULL OR prossimo_tentativo_il <= ${ora}::timestamptz)
          ORDER BY prossimo_tentativo_il NULLS FIRST, updated_at, id
          LIMIT ${this.limitePerGiro}::int`
    )
    for (const p of righe) {
      if (!this.compatibile(p, corrente, esito)) continue
      try {
        const trovato = await this.conTetto(() =>
          conservatore.cerca(this.contesto(p, credenziali), {
            chiaveIdempotenza: p.id,
            indiceSha256: p.indice_sha256,
          })
        )
        const adesso = quando()
        if (trovato === null) {
          if (await this.nonTrovato(tenantId, p, adesso)) esito.nonTrovati++
          continue
        }
        const id = comeTesto(trovato?.idVersamento).trim()
        if (id === '' || id.length > LUNGHEZZA_MASSIMA_ID_VERSAMENTO) {
          throw new Error('id_versamento inutilizzabile')
        }
        if (await this.trovato(tenantId, p, id, adesso)) esito.trovati++
      } catch (e) {
        esito.errori++
        this.logger.error(
          `Ricerca del versamento fallita per il pacchetto ${p.id} (azienda ${tenantId}): ${
            e instanceof Error ? e.name : 'errore'
          }`
        )
        await this.mettiInPausa(tenantId, p.id, 'INCERTO', quando()).catch(() => undefined)
      }
    }
  }

  /** `INCERTO` -> `VERSATO`: l'errore dell'incertezza non vale piu', resta nell'evento `INCERTO` della cronologia. */
  private async trovato(
    tenantId: string,
    p: RigaPacchettoRemoto,
    idVersamento: string,
    ora: Date
  ): Promise<boolean> {
    const scritti = await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          WITH agg AS (
            UPDATE pacchetti_conservazione
            SET stato = 'VERSATO', id_versamento = ${idVersamento}, ultimo_errore_codice = NULL,
                ultimo_errore_messaggio = NULL, prossimo_tentativo_il = NULL,
                versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'INCERTO'
              AND versione_riga = ${p.versione_riga}::int
            RETURNING id)
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, messaggio)
          SELECT ${tenantId}::uuid, id, 'TROVATO', 'INCERTO', 'VERSATO',
                 'Versamento ritrovato presso il conservatore'
          FROM agg`
    )
    return scritti > 0
  }

  /**
   * `INCERTO` -> `DA_VERSARE`: il conservatore non ha nulla, il versamento riparte con la stessa chiave.
   * M1 (review finale): `cerca()` gira fuori transazione e la configurazione puo' cambiare nel frattempo (PUT di C4: ambiente,
   * conservatore, archivio, tipo, classe). Come `riponi` di C6: configurazione `FOR SHARE` PRIMA del pacchetto (ordine dei
   * lock), e se non e' piu' quella della preparazione il pacchetto non resta `DA_VERSARE` nel vecchio ambiente (nessuno lo
   * annullerebbe piu') ma passa subito ad `ANNULLATO` col motivo di C4, con il suo evento.
   */
  private async nonTrovato(tenantId: string, p: RigaPacchettoRemoto, ora: Date): Promise<boolean> {
    return await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$transaction(async tx => {
          await impostaTimeoutLock(tx)
          const [c] = await tx.$queryRaw<
            {
              conservatore: string
              ambiente: string
              id_archivio: string
              tipi_attivi: string[]
              classi_documentali: unknown
              versamento_attivo: boolean
              verificata_il: Date | null
            }[]
          >`
            SELECT conservatore, ambiente, id_archivio, tipi_attivi, classi_documentali, versamento_attivo,
                   verificata_il
            FROM configurazioni_conservazione
            WHERE tenant_id = ${tenantId}::uuid
            FOR SHARE`
          const [riga] = await tx.$queryRaw<
            { stato: string; versione_riga: number; tipo: string; classe: string | null }[]
          >`
            SELECT p.stato::text AS stato, p.versione_riga::int AS versione_riga, p.tipo_documento::text AS tipo,
                   (SELECT d.metadati ->> 'classe_documentale' FROM documenti_pacchetto_conservazione d
                    WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id ORDER BY d.ordine LIMIT 1) AS classe
            FROM pacchetti_conservazione p
            WHERE p.id = ${p.id}::uuid AND p.tenant_id = ${tenantId}::uuid
            FOR UPDATE`
          if (!riga || riga.stato !== 'INCERTO' || riga.versione_riga !== p.versione_riga) {
            return false
          }
          const verdetto = c
            ? valutaConfigurazione(
                {
                  tipo: riga.tipo as TipoDocumentoConservazione,
                  conservatore: p.conservatore,
                  ambiente: p.ambiente,
                  idArchivio: p.id_archivio,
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
            SET stato = 'DA_VERSARE', prossimo_tentativo_il = NULL,
                versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'INCERTO'`
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, messaggio, creato_il)
            VALUES (${tenantId}::uuid, ${p.id}::uuid, 'NON_TROVATO', 'INCERTO', 'DA_VERSARE',
                    'Nessun versamento presso il conservatore: si riprova con la stessa chiave', clock_timestamp())`
          if (verdetto?.esito !== 'ANNULLA') return true
          await tx.$executeRaw`
            UPDATE pacchetti_conservazione
            SET stato = 'ANNULLATO', motivo_annullamento = ${verdetto.motivo}, prossimo_tentativo_il = NULL,
                versione_riga = versione_riga + 1, updated_at = ${ora}::timestamptz
            WHERE id = ${p.id}::uuid AND tenant_id = ${tenantId}::uuid AND stato = 'DA_VERSARE'`
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, creato_il)
            VALUES (${tenantId}::uuid, ${p.id}::uuid, 'ANNULLATO', 'DA_VERSARE', 'ANNULLATO', ${verdetto.motivo},
                    'Configurazione cambiata durante la ricerca: il pacchetto non viene riversato', clock_timestamp())`
          return true
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
    )
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * Il pacchetto e' interrogabile con le credenziali della configurazione corrente? Solo se conservatore, ambiente e
   * archivio coincidono: altrimenti le credenziali sono di un altro ambiente o di un altro conservatore.
   */
  private compatibile(
    p: RigaPacchettoRemoto,
    corrente: { conservatore: string; ambiente: string; idArchivio: string },
    esito: EsitoRiconciliazione
  ): boolean {
    if (
      p.conservatore === corrente.conservatore &&
      p.ambiente === corrente.ambiente &&
      p.id_archivio === corrente.idArchivio
    ) {
      return true
    }
    esito.saltati++
    return false
  }

  private contesto(
    p: RigaPacchettoRemoto,
    credenziali: CredenzialiConservatore
  ): ContestoConservatore {
    return {
      ambiente: p.ambiente as ContestoConservatore['ambiente'],
      credenziali,
      idArchivio: p.id_archivio,
    }
  }

  /**
   * Segno di rotazione: il pacchetto non si richiama prima di `ora + pausa`. `pausa` 0 = ancora in elaborazione
   * (si passa agli altri, al giro dopo tocca di nuovo a lui); predefinita `PAUSA_DOPO_ERRORE_MS` per i guasti.
   */
  private async mettiInPausa(
    tenantId: string,
    id: string,
    stato: 'VERSATO' | 'INCERTO',
    ora: Date,
    pausaMs: number = PAUSA_DOPO_ERRORE_MS
  ): Promise<void> {
    const fino = new Date(ora.getTime() + pausaMs)
    await nelContestoTenant(
      tenantId,
      async () =>
        await this.prisma.$executeRaw`
          UPDATE pacchetti_conservazione
          SET prossimo_tentativo_il = ${fino}::timestamptz, versione_riga = versione_riga + 1,
              updated_at = updated_at
          WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND stato::text = ${stato}`
    )
  }

  /** Chiamata al conservatore con un tetto di durata: allo scadere e' un errore (la chiamata appesa si lascia andare). */
  private async conTetto<T>(chiamata: () => Promise<T>): Promise<T> {
    const promessa = chiamata()
    promessa.catch(() => undefined)
    let timer: NodeJS.Timeout | undefined
    const scaduto = new Promise<never>((_, rifiuta) => {
      timer = setTimeout(
        () => rifiuta(new Error('Il conservatore non ha risposto in tempo')),
        this.timeoutConservatoreMs
      )
    })
    try {
      return await Promise.race([promessa, scaduto])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
