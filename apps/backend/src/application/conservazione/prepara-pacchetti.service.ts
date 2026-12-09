import { Inject, Injectable, Optional } from '@nestjs/common'
import { randomUUID } from 'crypto'
import { TenantContext } from '../../core/context/tenant-context'
import {
  TIPI_DOCUMENTO_CONSERVAZIONE,
  type AmbienteConservazione,
  type CodiceConservatore,
  type StatoPacchetto,
  type TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'
import { sha256Hex } from '../../domain/conservazione/impronte'
import { generaIndice } from '../../domain/conservazione/indice-pacchetto'
import { MetadatoMancanteError, costruisciMetadati } from '../../domain/conservazione/metadati'
import { terminiConservazioneAnni } from '../../domain/conservazione/scadenze'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { SorgenteFatture } from './sorgenti/sorgente-fatture'
import { SorgenteFir } from './sorgenti/sorgente-fir'
import { SorgenteRegistro } from './sorgenti/sorgente-registro'
import {
  giorno,
  type ContestoSorgente,
  type PacchettoCandidato,
  type RiferimentoSorgente,
  type Sorgente,
  type Tx,
} from './sorgenti/sorgente'

/**
 * Il modulo `conservazione` e' attivo per l'azienda? Porta minima di questo pezzo: il collegamento al catalogo dei
 * moduli (`ModuliAttiviService`, chiave `conservazione` aggiunta dal pezzo C4) lo fa il wiring di C6.
 */
export interface VerificaModuloConservazione {
  attivo(tenantId: string): Promise<boolean>
}
export const VERIFICA_MODULO_CONSERVAZIONE = Symbol('VERIFICA_MODULO_CONSERVAZIONE')

/** Le sorgenti per tipo (sostituibili nei test). */
export const SORGENTI_CONSERVAZIONE = Symbol('SORGENTI_CONSERVAZIONE')
export type SorgentiPerTipo = Readonly<Record<TipoDocumentoConservazione, Sorgente>>

export function sorgentiPredefinite(): SorgentiPerTipo {
  return {
    REGISTRO: new SorgenteRegistro(),
    FIR: new SorgenteFir(),
    FATTURA: new SorgenteFatture(),
  }
}

/** Quanti pacchetti nuovi per tipo e per giro: il resto viene al giro dopo (il job gira ogni ora). */
export const LIMITE_PACCHETTI_PER_TIPO = 50

export type MotivoSaltato =
  | 'MODULO_ASSENTE'
  | 'CONFIGURAZIONE_ASSENTE'
  | 'NON_VERIFICATA'
  | 'VERSAMENTO_NON_ATTIVO'
  | 'DATA_INIZIO_ASSENTE'
  | 'TIPO_NON_ATTIVO'
  | 'CLASSE_NON_CONFIGURATA'
  | 'FIR_SENZA_XFIR'
  | 'FATTURA_NON_PRONTA'
  | 'GIA_PREPARATO'
  | 'DA_RIPROVARE'
  | 'LIMITE_RAGGIUNTO'
  | 'METADATO_MANCANTE'
  | 'NOME_FILE_DUPLICATO'
  | 'SORGENTE_SPARITA'
  | 'SORGENTE_ILLEGGIBILE'
  | 'SHA_NON_CORRISPONDE'
  | 'ESITO_FISCALE_NON_DEFINITIVO'

export interface PacchettoCreato {
  id: string
  tipo: TipoDocumentoConservazione
  chiave: string
  versione: number
}

export interface EsitoPreparazione {
  creati: number
  creatiPerTipo: Record<TipoDocumentoConservazione, number>
  /** Motivo -> quanti (candidati o tipi, vedi il motivo). */
  saltati: Record<string, number>
  pacchetti: PacchettoCreato[]
}

export interface OpzioniPreparazione {
  /** Utente che ha chiesto «Prepara ora»; `null` per il job. */
  creatoDa: string | null
  limitePerTipo?: number
}

export interface PacchettoEsistente {
  id: string
  versione: number
  stato: StatoPacchetto
  /** Canale dichiarato dal documento del pacchetto (solo FATTURA: `SDI` o `ESTERNO`); assente per gli altri tipi. */
  canale?: string | null
}

export type DecisioneVersione =
  | {
      azione: 'CREA'
      versione: number
      sostituisceId: string | null
      /**
       * La versione sostituisce un pacchetto `VERSATO` o `CONSERVATO` (non uno annullato): il predecessore va marcato
       * come sostituito PRIMA dell'inserimento, altrimenti l'unico «un pacchetto vivo per chiave» lo respinge.
       */
      sostituisceVersato?: true
    }
  | { azione: 'SALTA'; motivo: 'GIA_PREPARATO' | 'DA_RIPROVARE' }

/**
 * Che cosa fa la preparazione davanti ai pacchetti gia' presenti per una chiave NELL'AMBIENTE della configurazione
 * (i pacchetti dell'altro ambiente non contano: TEST non blocca PRODUZIONE e viceversa) (§4.4, vincolo C5):
 * - nessun pacchetto: crea la versione 1;
 * - l'ultimo e' `ANNULLATO`: crea la versione successiva, che lo sostituisce;
 * - l'ultimo e' `RIFIUTATO` o `ERRORE_VERSAMENTO`: NON crea nulla, la nuova versione nasce solo da «Riprova» (C7).
 *   Il DB ammette anche questo caso (`sostituisce` accetta RIFIUTATO ed ERRORE_VERSAMENTO): lo vieta il codice;
 * - l'ultimo e' `VERSATO` o `CONSERVATO` e dichiara il canale `ESTERNO` (fattura conservata come «emessa a mano»), ma la
 *   sorgente oggi dice `SDI` (la fattura e' poi passata dallo SDI con esito definitivo): crea la versione successiva con
 *   il canale SDI e le notifiche, che sostituisce la precedente (G10, decisione Q3 = A). Il predecessore resta com'e'
 *   (e' cio' che e' stato consegnato) e viene solo marcato come sostituito;
 * - qualunque altro stato (vivo o `CONSERVATO`): gia' preparato, la chiave non si riversa.
 */
export function decidiVersione(
  esistenti: readonly PacchettoEsistente[],
  canaleSorgente?: 'SDI' | 'ESTERNO'
): DecisioneVersione {
  if (esistenti.length === 0) return { azione: 'CREA', versione: 1, sostituisceId: null }
  const ultimo = esistenti.reduce((a, b) => (b.versione > a.versione ? b : a))
  if (ultimo.stato === 'ANNULLATO') {
    return { azione: 'CREA', versione: ultimo.versione + 1, sostituisceId: ultimo.id }
  }
  if (ultimo.stato === 'RIFIUTATO' || ultimo.stato === 'ERRORE_VERSAMENTO') {
    return { azione: 'SALTA', motivo: 'DA_RIPROVARE' }
  }
  if (
    (ultimo.stato === 'VERSATO' || ultimo.stato === 'CONSERVATO') &&
    ultimo.canale === 'ESTERNO' &&
    canaleSorgente === 'SDI'
  ) {
    return {
      azione: 'CREA',
      versione: ultimo.versione + 1,
      sostituisceId: ultimo.id,
      sostituisceVersato: true,
    }
  }
  return { azione: 'SALTA', motivo: 'GIA_PREPARATO' }
}

export interface RigaConfigurazione {
  conservatore: CodiceConservatore
  ambiente: AmbienteConservazione
  id_archivio: string
  classi_documentali: unknown
  tipi_attivi: string[]
  responsabile_nome: string | null
  responsabile_ruolo: string | null
  versamento_attivo: boolean
  verificata_il: Date | null
  data_inizio: Date | null
}

interface RigaPacchetto {
  id: string
  chiave_naturale: string
  versione: number
  stato: StatoPacchetto
  created_at: Date
  canale?: string | null
}

export interface PacchettoDaInserire {
  id: string
  tipo: TipoDocumentoConservazione
  chiave: string
  versione: number
  sostituisceId: string | null
  candidato: PacchettoCandidato
  indice: Buffer
  indiceSha256: string
  documenti: {
    ordine: number
    nomeFile: string
    tipoMime: string
    sha256: string
    dimensione: number
    metadati: Record<string, string>
    sorgenteTabella: string
    sorgenteId: string
  }[]
  eventoCodice: string | null
  eventoMessaggio: string | null
  /** Vedi `DecisioneVersione.sostituisceVersato`. */
  sostituisceVersato: boolean
}

/** Costruisce il pacchetto (documenti, metadati, indice) di un candidato: unico punto, usato da preparazione e «Riprova». */
export function componiPacchetto(
  tipo: TipoDocumentoConservazione,
  candidato: PacchettoCandidato,
  scelta: {
    rif: RiferimentoSorgente
    versione: number
    sostituisceId: string | null
    sostituisceVersato?: boolean
  },
  correlati: readonly RigaPacchetto[],
  config: RigaConfigurazione,
  classi: Record<string, string>,
  titolare: { partita_iva: string; codice_fiscale: string | null },
  adesso: Date
): PacchettoDaInserire {
  const id = randomUUID()
  const nomi = new Set<string>()
  const documenti = candidato.documenti.map((d, i) => {
    if (nomi.has(d.nomeFile)) throw new NomeFileDuplicatoError(d.nomeFile)
    nomi.add(d.nomeFile)
    const sha256 = sha256Hex(d.contenuto)
    const ordine = i + 1
    const metadati = costruisciMetadati(tipo, {
      ...d.metadatiTipo,
      identificativo: `${id}:${ordine}`,
      data_documento: d.dataDocumento,
      tipo_documentale: d.tipoDocumentale,
      titolare_partita_iva: titolare.partita_iva,
      // Senza codice fiscale registrato si usa la partita IVA (per le societa' coincidono).
      titolare_codice_fiscale: titolare.codice_fiscale ?? titolare.partita_iva,
      impronta_sha256: sha256,
      formato: d.tipoMime,
      versione: scelta.versione,
      tempo_conservazione_anni: terminiConservazioneAnni(tipo),
      classe_documentale: classi[tipo],
      responsabile_nome: config.responsabile_nome,
      responsabile_ruolo: config.responsabile_ruolo,
    })
    return {
      ordine,
      nomeFile: d.nomeFile,
      tipoMime: d.tipoMime,
      sha256,
      dimensione: d.contenuto.length,
      metadati,
      sorgenteTabella: d.sorgenteTabella,
      sorgenteId: d.sorgenteId,
    }
  })
  const indice = generaIndice({
    id,
    tipo,
    versione: scelta.versione,
    chiaveNaturale: candidato.chiave,
    titolare: {
      partitaIva: titolare.partita_iva,
      codiceFiscale: titolare.codice_fiscale ?? undefined,
    },
    periodo: { da: candidato.periodoDa, a: candidato.periodoA },
    creatoIl: adesso,
    documenti: documenti.map(d => ({
      nomeFile: d.nomeFile,
      tipoMime: d.tipoMime,
      dimensione: d.dimensione,
      sha256: d.sha256,
      metadati: d.metadati,
    })),
  })

  let eventoCodice: string | null = null
  let eventoMessaggio: string | null = null
  if (scelta.sostituisceId !== null && scelta.sostituisceVersato === true) {
    eventoCodice = 'SOSTITUISCE_VERSATO'
    eventoMessaggio = `Fattura passata dallo SDI: sostituisce il pacchetto ${scelta.sostituisceId} versato come emessa a mano`
  } else if (scelta.sostituisceId !== null) {
    eventoCodice = 'SOSTITUISCE_ANNULLATO'
    eventoMessaggio = `Sostituisce il pacchetto annullato ${scelta.sostituisceId}`
  } else if (scelta.rif.prefissoCorrelati) {
    const precedente = correlati
      .filter(
        c =>
          c.chiave_naturale !== candidato.chiave &&
          c.chiave_naturale.startsWith(scelta.rif.prefissoCorrelati as string)
      )
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0]
    if (precedente) {
      eventoCodice = 'NUOVA_VERSIONE_SORGENTE'
      eventoMessaggio = `Nuova versione della sorgente; pacchetto precedente ${precedente.id}`
    }
  }
  return {
    id,
    tipo,
    chiave: candidato.chiave,
    versione: scelta.versione,
    sostituisceId: scelta.sostituisceId,
    candidato,
    indice: indice.xml,
    indiceSha256: indice.sha256,
    documenti,
    eventoCodice,
    eventoMessaggio,
    sostituisceVersato: scelta.sostituisceVersato === true,
  }
}

/** Tre INSERT in blocco (pacchetti, documenti, eventi CREATO), a prescindere da quanti pacchetti sono. */
export async function inserisciPacchetti(
  tx: Tx,
  tenantId: string,
  config: RigaConfigurazione,
  pacchetti: readonly PacchettoDaInserire[],
  creatoDa: string | null
): Promise<Set<string>> {
  const righePacchetti = JSON.stringify(
    pacchetti.map(p => ({
      id: p.id,
      tipo: p.tipo,
      chiave: p.chiave,
      versione: p.versione,
      sostituisce_id: p.sostituisceId,
      periodo_da: giorno(p.candidato.periodoDa),
      periodo_a: giorno(p.candidato.periodoA),
      scadenza: p.candidato.scadenza ? giorno(p.candidato.scadenza) : null,
      indice_b64: p.indice.toString('base64'),
      indice_sha256: p.indiceSha256,
      numero_documenti: p.documenti.length,
      dimensione_byte: p.documenti.reduce((s, d) => s + d.dimensione, 0),
    }))
  )
  const inseriti = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO pacchetti_conservazione
      (id, tenant_id, tipo_documento, chiave_naturale, versione, sostituisce_id, conservatore, ambiente,
       id_archivio, periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti,
       dimensione_byte, creato_da, updated_at)
    SELECT x.id, ${tenantId}::uuid, x.tipo::tipo_documento_conservazione, x.chiave, x.versione,
           x.sostituisce_id, ${config.conservatore}, ${config.ambiente}, ${config.id_archivio},
           x.periodo_da, x.periodo_a, x.scadenza, decode(x.indice_b64, 'base64'), x.indice_sha256,
           x.numero_documenti, x.dimensione_byte, ${creatoDa}::uuid, now()
    FROM jsonb_to_recordset(${righePacchetti}::jsonb) AS x(
      id uuid, tipo text, chiave text, versione int, sostituisce_id uuid, periodo_da date, periodo_a date,
      scadenza date, indice_b64 text, indice_sha256 text, numero_documenti int, dimensione_byte bigint)
    ON CONFLICT DO NOTHING
    RETURNING id::text AS id`
  const ids = inseriti.map(r => r.id)
  if (ids.length === 0) return new Set()

  const righeDocumenti = JSON.stringify(
    pacchetti.flatMap(p =>
      p.documenti.map(d => ({
        pacchetto_id: p.id,
        ordine: d.ordine,
        nome_file: d.nomeFile,
        tipo_mime: d.tipoMime,
        sha256: d.sha256,
        dimensione: d.dimensione,
        metadati: d.metadati,
        sorgente_tabella: d.sorgenteTabella,
        sorgente_id: d.sorgenteId,
      }))
    )
  )
  await tx.$executeRaw`
    INSERT INTO documenti_pacchetto_conservazione
      (tenant_id, pacchetto_id, ordine, nome_file, tipo_mime, sha256, dimensione, metadati, sorgente_tabella,
       sorgente_id)
    SELECT ${tenantId}::uuid, x.pacchetto_id, x.ordine, x.nome_file, x.tipo_mime, x.sha256, x.dimensione,
           x.metadati, x.sorgente_tabella, x.sorgente_id
    FROM jsonb_to_recordset(${righeDocumenti}::jsonb) AS x(
      pacchetto_id uuid, ordine int, nome_file text, tipo_mime text, sha256 text, dimensione bigint,
      metadati jsonb, sorgente_tabella text, sorgente_id uuid)
    WHERE x.pacchetto_id = ANY(${ids}::uuid[])`

  const righeEventi = JSON.stringify(
    pacchetti.map(p => ({
      pacchetto_id: p.id,
      codice: p.eventoCodice,
      messaggio: p.eventoMessaggio,
    }))
  )
  await tx.$executeRaw`
    INSERT INTO eventi_pacchetto_conservazione
      (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id)
    SELECT ${tenantId}::uuid, x.pacchetto_id, 'CREATO', NULL, 'DA_VERSARE'::stato_pacchetto_conservazione,
           x.codice, x.messaggio, ${creatoDa}::uuid
    FROM jsonb_to_recordset(${righeEventi}::jsonb) AS x(pacchetto_id uuid, codice text, messaggio text)
    WHERE x.pacchetto_id = ANY(${ids}::uuid[])`
  return new Set(ids)
}

const vuoto = (): EsitoPreparazione => ({
  creati: 0,
  creatiPerTipo: { REGISTRO: 0, FIR: 0, FATTURA: 0 },
  saltati: {},
  pacchetti: [],
})

const conta = (saltati: Record<string, number>, motivo: string, n = 1) => {
  if (n > 0) saltati[motivo] = (saltati[motivo] ?? 0) + n
}

export function classiDocumentali(valore: unknown): Record<string, string> {
  const r: Record<string, string> = {}
  if (valore !== null && typeof valore === 'object' && !Array.isArray(valore)) {
    for (const [k, v] of Object.entries(valore))
      if (typeof v === 'string' && v.trim() !== '') r[k] = v
  }
  return r
}

/**
 * Preparazione dei pacchetti di versamento (C5, piano §4.5 e §4.7): per un'azienda, legge le sorgenti immutabili dei
 * tipi attivi dalla `data_inizio`, costruisce documenti, metadati e indice con il dominio C2 e scrive i pacchetti
 * `DA_VERSARE` con i loro documenti e l'evento `CREATO`. Non versa nulla e non chiama il conservatore.
 *
 * Tutto in UNA transazione, che prende `FOR SHARE` la configurazione dell'azienda: la PUT di C4 (che la modifica e
 * annulla i `DA_VERSARE`) aspetta la fine della preparazione, e una preparazione che parte dopo la PUT legge la
 * configurazione nuova. Idempotente: l'unico parziale «un pacchetto vivo per chiave» e `ON CONFLICT DO NOTHING`
 * rendono innocua una seconda preparazione, anche concomitante. Il numero di query non dipende dal numero di sorgenti.
 */
@Injectable()
export class PreparaPacchettiService {
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly prisma: PrismaService,
    @Inject(VERIFICA_MODULO_CONSERVAZIONE) private readonly moduli: VerificaModuloConservazione,
    @Optional()
    @Inject(SORGENTI_CONSERVAZIONE)
    private readonly sorgenti: SorgentiPerTipo = sorgentiPredefinite()
  ) {}

  async preparaAzienda(
    tenantId: string,
    opzioni: OpzioniPreparazione = { creatoDa: null }
  ): Promise<EsitoPreparazione> {
    if (!(await this.moduli.attivo(tenantId))) {
      return { ...vuoto(), saltati: { MODULO_ASSENTE: 1 } }
    }
    return await TenantContext.run(
      { tenantId },
      async () =>
        await this.prisma.$transaction(tx => this.prepara(tx, tenantId, opzioni), {
          timeout: 120_000,
          maxWait: 30_000,
        })
    )
  }

  private async prepara(
    tx: Tx,
    tenantId: string,
    opzioni: OpzioniPreparazione
  ): Promise<EsitoPreparazione> {
    const esito = vuoto()
    // Lock di lettura sulla configurazione per tutta la transazione (vedi la nota della classe).
    const [config] = await tx.$queryRaw<RigaConfigurazione[]>`
      SELECT conservatore, ambiente, id_archivio, classi_documentali, tipi_attivi, responsabile_nome,
             responsabile_ruolo, versamento_attivo, verificata_il, data_inizio
      FROM configurazioni_conservazione
      WHERE tenant_id = ${tenantId}::uuid
      FOR SHARE`
    if (!config) return { ...esito, saltati: { CONFIGURAZIONE_ASSENTE: 1 } }
    if (config.verificata_il === null) return { ...esito, saltati: { NON_VERIFICATA: 1 } }
    if (!config.versamento_attivo) return { ...esito, saltati: { VERSAMENTO_NON_ATTIVO: 1 } }
    // D3: senza una data di inizio scelta dall'ADMIN non si prepara nulla (fail-closed: niente alluvione di storico).
    if (config.data_inizio === null) return { ...esito, saltati: { DATA_INIZIO_ASSENTE: 1 } }

    const azienda = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { partitaIva: true, codiceFiscale: true },
    })
    const titolare = azienda
      ? { partita_iva: azienda.partitaIva, codice_fiscale: azienda.codiceFiscale }
      : undefined
    if (!titolare) return { ...esito, saltati: { CONFIGURAZIONE_ASSENTE: 1 } }
    const ctx: ContestoSorgente = {
      tenantId,
      dataInizio: new Date(`${giorno(config.data_inizio)}T00:00:00.000Z`),
      titolare: { partitaIva: titolare.partita_iva, codiceFiscale: titolare.codice_fiscale },
    }
    const classi = classiDocumentali(config.classi_documentali)
    const adesso = this.orologio()
    const limite = opzioni.limitePerTipo ?? LIMITE_PACCHETTI_PER_TIPO

    const daInserire: PacchettoDaInserire[] = []
    for (const tipo of TIPI_DOCUMENTO_CONSERVAZIONE) {
      if (!config.tipi_attivi.includes(tipo)) {
        conta(esito.saltati, 'TIPO_NON_ATTIVO')
        continue
      }
      // La classe e' scritta nei metadati dell'indice, che poi non si corregge piu': senza classe non si prepara
      // nulla (un cambio di classe successivo lo gestisce C4, annullando i DA_VERSARE con CAMBIO_CLASSE).
      if (!classi[tipo]) {
        conta(esito.saltati, 'CLASSE_NON_CONFIGURATA')
        continue
      }
      const sorgente = this.sorgenti[tipo]
      const { candidati, esclusi } = await sorgente.elenca(tx, ctx)
      for (const [motivo, n] of Object.entries(esclusi)) conta(esito.saltati, motivo, n)
      if (candidati.length === 0) continue

      const esistenti = await this.leggiEsistenti(
        tx,
        tenantId,
        config.ambiente,
        candidati.map(c => c.chiave)
      )
      const nuovi: {
        rif: RiferimentoSorgente
        versione: number
        sostituisceId: string | null
        sostituisceVersato: boolean
      }[] = []
      for (const rif of candidati) {
        const decisione = decidiVersione(esistenti.get(rif.chiave) ?? [], rif.canale)
        if (decisione.azione === 'SALTA') conta(esito.saltati, decisione.motivo)
        else
          nuovi.push({
            rif,
            versione: decisione.versione,
            sostituisceId: decisione.sostituisceId,
            sostituisceVersato: decisione.sostituisceVersato === true,
          })
      }
      if (nuovi.length === 0) continue
      const scelti = nuovi.slice(0, limite)
      conta(esito.saltati, 'LIMITE_RAGGIUNTO', nuovi.length - scelti.length)

      const costruiti = await sorgente.costruisci(
        tx,
        ctx,
        scelti.map(s => s.rif)
      )
      const correlati = await this.leggiCorrelati(
        tx,
        tenantId,
        tipo,
        config.ambiente,
        scelti.flatMap(s => (s.rif.prefissoCorrelati ? [s.rif.prefissoCorrelati] : []))
      )
      const perChiave = new Map(scelti.map(s => [s.rif.chiave, s]))
      for (const c of costruiti) {
        if (c.tipo === 'SALTATO') {
          conta(esito.saltati, c.motivo)
          continue
        }
        const scelta = perChiave.get(c.pacchetto.chiave)
        if (!scelta) continue
        try {
          daInserire.push(
            componiPacchetto(tipo, c.pacchetto, scelta, correlati, config, classi, titolare, adesso)
          )
        } catch (errore) {
          if (errore instanceof MetadatoMancanteError) {
            conta(esito.saltati, 'METADATO_MANCANTE')
            continue
          }
          if (errore instanceof NomeFileDuplicatoError) {
            conta(esito.saltati, 'NOME_FILE_DUPLICATO')
            continue
          }
          throw errore
        }
      }
    }

    if (daInserire.length === 0) return esito
    // Prima di inserire una versione che sostituisce un VERSATO/CONSERVATO, quel pacchetto esce dall'unico «vivo».
    // La marcatura e' atomica con l'inserimento (stessa transazione) e rilegge lo stato sotto lock: se nel frattempo il
    // predecessore non e' piu' VERSATO/CONSERVATO (per esempio la riconciliazione lo ha rifiutato) o e' gia' marcato,
    // la versione nuova NON si inserisce (nessuna v2 senza evento SOSTITUITO e senza avviso): ci pensa il giro dopo.
    const marcati = await this.marcaSostituiti(
      tx,
      tenantId,
      daInserire.flatMap(p => (p.sostituisceVersato && p.sostituisceId ? [p] : [])),
      adesso
    )
    for (let i = daInserire.length - 1; i >= 0; i--) {
      const p = daInserire[i]
      if (p.sostituisceVersato && p.sostituisceId && !marcati.has(p.sostituisceId)) {
        conta(esito.saltati, 'GIA_PREPARATO')
        daInserire.splice(i, 1)
      }
    }
    if (daInserire.length === 0) return esito
    const inseriti = await inserisciPacchetti(tx, tenantId, config, daInserire, opzioni.creatoDa)
    for (const p of daInserire) {
      if (!inseriti.has(p.id)) {
        // Una preparazione concomitante ha scritto la stessa chiave un attimo prima.
        conta(esito.saltati, 'GIA_PREPARATO')
        continue
      }
      esito.creati++
      esito.creatiPerTipo[p.tipo]++
      esito.pacchetti.push({ id: p.id, tipo: p.tipo, chiave: p.chiave, versione: p.versione })
    }
    return esito
  }

  /**
   * Marca come sostituiti i pacchetti `VERSATO`/`CONSERVATO` di cui si sta per inserire la versione successiva e lascia
   * l'evento `SOSTITUITO` (solo inserimento). La marcatura e' scritta una volta sola (trigger): se un'altra
   * preparazione l'ha gia' fatta, l'UPDATE non tocca la riga e non nasce nessun evento.
   */
  private async marcaSostituiti(
    tx: Tx,
    tenantId: string,
    sostituzioni: readonly PacchettoDaInserire[],
    ora: Date
  ): Promise<Set<string>> {
    if (sostituzioni.length === 0) return new Set()
    const righe = JSON.stringify(
      sostituzioni.map(p => ({ id: p.sostituisceId, versione: p.versione }))
    )
    const marcati = await tx.$queryRaw<{ id: string }[]>`
      WITH marcati AS (
        UPDATE pacchetti_conservazione p
        SET sostituito_il = ${ora}::timestamptz, versione_riga = p.versione_riga + 1, updated_at = ${ora}::timestamptz
        FROM jsonb_to_recordset(${righe}::jsonb) AS x(id uuid, versione int)
        WHERE p.id = x.id AND p.tenant_id = ${tenantId}::uuid
          AND p.stato IN ('VERSATO', 'CONSERVATO') AND p.sostituito_il IS NULL
        RETURNING p.id, x.versione),
      eventi AS (
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice, messaggio)
        SELECT ${tenantId}::uuid, id, 'SOSTITUITO', 'SDI_DEFINITIVO',
               'La fattura e passata dallo SDI: sostituito dalla versione ' || versione || ' con canale SDI e notifiche'
        FROM marcati)
      SELECT id::text AS id FROM marcati`
    return new Set(marcati.map(r => r.id))
  }

  private async leggiEsistenti(
    tx: Tx,
    tenantId: string,
    ambiente: AmbienteConservazione,
    chiavi: readonly string[]
  ): Promise<Map<string, PacchettoEsistente[]>> {
    const righe = await tx.$queryRaw<RigaPacchetto[]>`
      SELECT p.id::text AS id, p.chiave_naturale, p.versione, p.stato::text AS stato, p.created_at,
             -- Solo le fatture hanno un canale (nei metadati del documento principale).
             (SELECT d.metadati ->> 'canale' FROM documenti_pacchetto_conservazione d
              WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id AND d.sorgente_tabella = 'documenti_fattura'
              ORDER BY d.ordine LIMIT 1) AS canale
      FROM pacchetti_conservazione p
      WHERE p.tenant_id = ${tenantId}::uuid AND p.ambiente = ${ambiente}
        AND p.chiave_naturale = ANY(${[...chiavi]}::text[])`
    const perChiave = new Map<string, PacchettoEsistente[]>()
    for (const r of righe) {
      const lista = perChiave.get(r.chiave_naturale) ?? []
      lista.push({ id: r.id, versione: r.versione, stato: r.stato, canale: r.canale ?? null })
      perChiave.set(r.chiave_naturale, lista)
    }
    return perChiave
  }

  /** Pacchetti precedenti dello stesso oggetto sotto un'altra chiave (per esempio un'altra versione dell'xFIR). */
  private async leggiCorrelati(
    tx: Tx,
    tenantId: string,
    tipo: TipoDocumentoConservazione,
    ambiente: AmbienteConservazione,
    prefissi: readonly string[]
  ): Promise<RigaPacchetto[]> {
    if (prefissi.length === 0) return []
    return await tx.$queryRaw<RigaPacchetto[]>`
      SELECT p.id::text AS id, p.chiave_naturale, p.versione, p.stato::text AS stato, p.created_at
      FROM pacchetti_conservazione p
      WHERE p.tenant_id = ${tenantId}::uuid AND p.tipo_documento::text = ${tipo} AND p.ambiente = ${ambiente}
        AND EXISTS (SELECT 1 FROM unnest(${[...new Set(prefissi)]}::text[]) AS pre(v)
                    WHERE left(p.chiave_naturale, length(pre.v)) = pre.v)`
  }
}

export class NomeFileDuplicatoError extends Error {
  constructor(nomeFile: string) {
    super(`Nome file duplicato nel pacchetto: ${nomeFile}`)
    this.name = 'NomeFileDuplicatoError'
  }
}
