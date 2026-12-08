// Configurazione della conservazione a norma per azienda (piano H, C4, §4.1, §4.3, §4.6): conservatore,
// ambiente, credenziali cifrate, archivio, classi documentali, tipi attivi, responsabile, onboarding,
// data di inizio (D3) e interruttore `versamento_attivo` (spento di default, acceso solo con verifica
// riuscita e onboarding completo). Le credenziali NON escono mai dall'API: si possono solo sostituire.
//
// Lock ottimistico con `versione` (0 = nessuna riga) e riga `FOR UPDATE`, come la configurazione SDI.
// Audit senza segreti: solo i NOMI dei campi cambiati. Un PUT che cambia ambiente, conservatore, archivio
// o tipi attivi annulla (D5) i pacchetti DA_VERSARE dell'azienda nella stessa transazione, con evento.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Prisma } from '@prisma/client'
import {
  AMBIENTI_CONSERVAZIONE,
  CODICI_CONSERVATORE,
  TIPI_DOCUMENTO_CONSERVAZIONE,
  type AmbienteConservazione,
  type CodiceConservatore,
  type MotivoAnnullamento,
  type TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'
import { cifraSegreto, decifraSegreto } from '../../infrastructure/crypto/segreti'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { impostaTimeoutLock, OPZIONI_TRANSAZIONE_SCRITTURA } from '../listino/lock-listino'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import type {
  ContestoConservatore,
  CredenzialiConservatore,
  EsitoVerificaConservatore,
} from './conservatore.port'
import { ConservatoreNonDisponibileError, RegistroConservatori } from './registro-conservatori'

/** Nome della variabile con la chiave di cifratura (solo per i messaggi d'errore; la lettura usa il literal, cosi' la guardia di produzione la vede). */
export const VARIABILE_CHIAVE_CIFRATURA_CONSERVAZIONE = 'CONSERVAZIONE_CREDENTIAL_ENC_KEY'

/** Checklist di onboarding (§4.6): senza blocchi oltre la verifica, ma `versamento_attivo` la esige completa. */
export const PASSI_ONBOARDING_CONSERVAZIONE = [
  'CONTRATTO_CONSERVATORE',
  'ATTO_NOMINA_RESPONSABILE',
  'CLASSI_DOCUMENTALI_CONFIGURATE',
  'DPA_ACCETTATO',
] as const
export type PassoOnboardingConservazione = (typeof PASSI_ONBOARDING_CONSERVAZIONE)[number]

const MAX_CHIAVI_CREDENZIALI = 10
const MAX_LUNGHEZZA_VALORE = 500
const MAX_LUNGHEZZA_CLASSE = 100
const MAX_LUNGHEZZA_ARCHIVIO = 200
const MAX_LUNGHEZZA_RESPONSABILE = 200

export interface ConfigurazioneConservazioneVista {
  conservatore: CodiceConservatore
  ambiente: AmbienteConservazione
  /** Sempre true quando la riga esiste (la creazione le esige): mai il contenuto. */
  credenzialiImpostate: boolean
  idArchivio: string
  classiDocumentali: Record<string, string>
  tipiAttivi: TipoDocumentoConservazione[]
  responsabileNome: string | null
  responsabileRuolo: string | null
  /** Passo -> chi e quando lo ha spuntato. Solo i passi spuntati. */
  onboarding: Record<string, { il: string; da: string | null }>
  passiOnboarding: readonly PassoOnboardingConservazione[]
  versamentoAttivo: boolean
  /** `YYYY-MM-DD` (D3). */
  dataInizio: string | null
  verificataIl: string | null
  ultimoEsitoVerifica: string | null
  versione: number
  modificatoIl: string
  /** Conservatori ammessi in questo ambiente (il `fake` manca in produzione). */
  conservatoriDisponibili: CodiceConservatore[]
}

export interface DatiConfigurazioneConservazione {
  conservatore: string
  ambiente: string
  idArchivio: string
  /** Obbligatorie alla creazione; `undefined` = non toccare; oggetto = sostituisce. */
  credenziali?: Record<string, string>
  /** `undefined` = non toccare. */
  classiDocumentali?: Record<string, string>
  tipiAttivi?: string[]
  responsabileNome?: string | null
  responsabileRuolo?: string | null
  /** Passo -> spuntato o no. `undefined` = non toccare; i passi non nominati restano come sono. */
  onboarding?: Record<string, boolean>
  /** `YYYY-MM-DD`, al massimo l'inizio dell'anno in corso. `null` = rimossa. */
  dataInizio?: string | null
  /** 0 se la configurazione non esiste ancora. */
  versione: number
}

/** Configurazione col contesto del conservatore (credenziali in chiaro): solo per il job di versamento e la preparazione. Mai nelle risposte API. */
export interface ConfigurazionePerVersamento {
  conservatore: CodiceConservatore
  versamentoAttivo: boolean
  verificata: boolean
  versione: number
  tipiAttivi: TipoDocumentoConservazione[]
  classiDocumentali: Record<string, string>
  dataInizio: string | null
  contesto: ContestoConservatore
}

interface RigaConfigurazione {
  id: string
  conservatore: string
  ambiente: string
  credenziali_cifrate: string
  id_archivio: string
  classi_documentali: Record<string, string>
  tipi_attivi: string[]
  responsabile_nome: string | null
  responsabile_ruolo: string | null
  onboarding: Record<string, { il: string; da: string | null }>
  versamento_attivo: boolean
  data_inizio: string | null
  verificata_il: Date | null
  ultimo_esito_verifica: string | null
  versione: number
  updated_at: Date
}

const COLONNE = Prisma.sql`id::text AS id, conservatore, ambiente, credenziali_cifrate, id_archivio,
  classi_documentali, tipi_attivi, responsabile_nome, responsabile_ruolo, onboarding, versamento_attivo,
  to_char(data_inizio, 'YYYY-MM-DD') AS data_inizio, verificata_il, ultimo_esito_verifica, versione, updated_at`

const versioneSuperata = () =>
  new ConflictException({
    error: 'VERSIONE_SUPERATA',
    message:
      'La configurazione è stata modificata nel frattempo: ricarica per vedere i dati aggiornati.',
  })
const assente = () =>
  new NotFoundException({
    error: 'CONFIGURAZIONE_ASSENTE',
    message: 'L’azienda non ha ancora una configurazione della conservazione.',
  })

const eNonVuota = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const eOggetto = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `YYYY-MM-DD` esistente nel calendario. */
function eDataIso(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00.000Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** Data di calendario `YYYY-MM-DD` nel fuso Europe/Rome (non UTC: nella prima ora dell'anno italiano l'anno UTC e' ancora il precedente). */
export function dataRoma(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

/** Toglie i valori delle credenziali da un testo e lo tronca a 300 caratteri (il dettaglio della verifica arriva da un servizio esterno). */
export function ripulisciDettaglio(testo: string, credenziali: CredenzialiConservatore): string {
  let out = testo
  for (const v of Object.values(credenziali)) {
    if (typeof v !== 'string' || v.length < 3) continue
    const b64 = Buffer.from(v, 'utf8').toString('base64')
    const forme = new Set([
      v,
      encodeURIComponent(v),
      encodeURI(v),
      b64,
      b64.replace(/=+$/, ''),
      Buffer.from(v, 'utf8').toString('base64url'),
    ])
    for (const f of forme) if (f.length >= 3) out = out.split(f).join('***')
  }
  return out.slice(0, 300)
}

/**
 * Cio' che impedisce di tenere acceso il versamento (null = niente): checklist incompleta (409), data di
 * inizio assente (422, D3), nessun tipo attivo o tipo senza classe documentale (409).
 */
type Ostacolo = {
  stato: 409 | 422
  error: string
  message: string
  details?: Record<string, unknown>
}

function ostacoliAlVersamento(c: {
  onboarding: Record<string, unknown> | null
  dataInizio: string | null
  tipiAttivi: string[]
  classiDocumentali: Record<string, string> | null
}): Ostacolo[] {
  const out: Ostacolo[] = []
  const mancanti = PASSI_ONBOARDING_CONSERVAZIONE.filter(p => !c.onboarding?.[p])
  if (mancanti.length > 0)
    out.push({
      stato: 409,
      error: 'ONBOARDING_INCOMPLETO',
      message: 'Completa la checklist di onboarding prima di attivare il versamento.',
      details: { passiMancanti: mancanti },
    })
  if (c.dataInizio === null)
    out.push({
      stato: 422,
      error: 'DATA_INIZIO_OBBLIGATORIA',
      message:
        'Indica la data da cui versare i documenti (dall’inizio dell’anno in corso a oggi) prima di attivare il versamento.',
    })
  const senzaClasse = c.tipiAttivi.filter(t => !eNonVuota(c.classiDocumentali?.[t]))
  if (c.tipiAttivi.length === 0 || senzaClasse.length > 0)
    out.push({
      stato: 409,
      error: 'CLASSI_MANCANTI',
      message:
        c.tipiAttivi.length === 0
          ? 'Attiva almeno un tipo di documento prima di attivare il versamento.'
          : 'Indica la classe documentale di ogni tipo di documento attivo prima di attivare il versamento.',
      details: { tipiSenzaClasse: senzaClasse },
    })
  return out
}

/** Il primo ostacolo (null = niente). */
const ostacoloAlVersamento = (c: Parameters<typeof ostacoliAlVersamento>[0]): Ostacolo | null =>
  ostacoliAlVersamento(c)[0] ?? null

function vista(
  r: RigaConfigurazione,
  conservatoriDisponibili: CodiceConservatore[]
): ConfigurazioneConservazioneVista {
  return {
    conservatore: r.conservatore as CodiceConservatore,
    ambiente: r.ambiente as AmbienteConservazione,
    credenzialiImpostate: r.credenziali_cifrate.length > 0,
    idArchivio: r.id_archivio,
    classiDocumentali: r.classi_documentali ?? {},
    tipiAttivi: r.tipi_attivi as TipoDocumentoConservazione[],
    responsabileNome: r.responsabile_nome,
    responsabileRuolo: r.responsabile_ruolo,
    onboarding: r.onboarding ?? {},
    passiOnboarding: PASSI_ONBOARDING_CONSERVAZIONE,
    versamentoAttivo: r.versamento_attivo,
    dataInizio: r.data_inizio,
    verificataIl: r.verificata_il ? r.verificata_il.toISOString() : null,
    ultimoEsitoVerifica: r.ultimo_esito_verifica,
    versione: r.versione,
    modificatoIl: r.updated_at.toISOString(),
    conservatoriDisponibili,
  }
}

@Injectable()
export class ConfigurazioneConservazioneService {
  /** Orologio sostituibile nei test (confine dell'anno in Europe/Rome). */
  adesso: () => Date = () => new Date()

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly registro: RegistroConservatori
  ) {}

  private chiaveObbligatoria(): string {
    const c = this.config.get<string>('CONSERVAZIONE_CREDENTIAL_ENC_KEY') ?? ''
    if (!c) {
      throw new ConflictException({
        error: 'CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE',
        message: `La cifratura delle credenziali della conservazione non è configurata sul server (${VARIABILE_CHIAVE_CIFRATURA_CONSERVAZIONE}).`,
      })
    }
    return c
  }

  async leggi(tenantId: string): Promise<ConfigurazioneConservazioneVista> {
    return nelContestoTenant(tenantId, async () => {
      const righe = await this.prisma.$queryRaw<RigaConfigurazione[]>`
        SELECT ${COLONNE} FROM "configurazioni_conservazione" WHERE tenant_id = ${tenantId}::uuid`
      if (!righe[0]) throw assente()
      return vista(righe[0], this.registro.codiciDisponibili())
    })
  }

  /**
   * Configurazione col contesto del conservatore, credenziali DECIFRATE, per il job di versamento e la
   * preparazione dei pacchetti. Null se l'azienda non ha una configurazione. Le credenziali restano in
   * memoria per la durata della chiamata: mai loggate, mai restituite da una rotta.
   */
  async leggiPerVersamento(tenantId: string): Promise<ConfigurazionePerVersamento | null> {
    return nelContestoTenant(tenantId, async () => {
      const righe = await this.prisma.$queryRaw<RigaConfigurazione[]>`
        SELECT ${COLONNE} FROM "configurazioni_conservazione" WHERE tenant_id = ${tenantId}::uuid`
      const r = righe[0]
      if (!r) return null
      return {
        conservatore: r.conservatore as CodiceConservatore,
        versamentoAttivo: r.versamento_attivo,
        verificata: r.verificata_il !== null,
        versione: r.versione,
        tipiAttivi: r.tipi_attivi as TipoDocumentoConservazione[],
        classiDocumentali: r.classi_documentali ?? {},
        dataInizio: r.data_inizio,
        contesto: {
          ambiente: r.ambiente as AmbienteConservazione,
          credenziali: this.decifraCredenziali(r.credenziali_cifrate),
          idArchivio: r.id_archivio,
        },
      }
    })
  }

  /**
   * Crea (versione 0) o aggiorna la configurazione. Cambiare conservatore, ambiente, archivio o
   * credenziali invalida la verifica e spegne `versamento_attivo`. Se cambia ambiente, conservatore,
   * archivio o un tipo esce da `tipi_attivi`, i pacchetti DA_VERSARE dell'azienda diventano ANNULLATO
   * (D5), col motivo corrispondente, nella stessa transazione.
   */
  async imposta(
    tenantId: string,
    utenteId: string,
    dati: DatiConfigurazioneConservazione
  ): Promise<ConfigurazioneConservazioneVista & { pacchettiAnnullati: number }> {
    this.validaDati(dati)
    const chiave = this.chiaveObbligatoria()
    const credenzialiCifrate =
      dati.credenziali === undefined
        ? undefined
        : cifraSegreto(
            JSON.stringify(dati.credenziali),
            chiave,
            VARIABILE_CHIAVE_CIFRATURA_CONSERVAZIONE
          )
    const disponibili = this.registro.codiciDisponibili()

    return nelContestoTenant(tenantId, () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          const righe = await tx.$queryRaw<RigaConfigurazione[]>`
            SELECT ${COLONNE} FROM "configurazioni_conservazione"
            WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`
          const attuale = righe[0]
          if ((attuale?.versione ?? 0) !== dati.versione) throw versioneSuperata()
          // D3: l'intervallo si controlla solo se la data cambia (o e' la prima): un PUT che rimanda la data
          // gia salvata resta valido anche dopo il cambio d'anno.
          if (dati.dataInizio && dati.dataInizio !== (attuale?.data_inizio ?? null))
            this.validaIntervalloDataInizio(dati.dataInizio)
          const adesso = new Date().toISOString()
          const spunte = (precedenti: RigaConfigurazione['onboarding']) => {
            const nuovo = { ...precedenti }
            for (const [passo, fatto] of Object.entries(dati.onboarding ?? {})) {
              if (!fatto) delete nuovo[passo]
              else if (!nuovo[passo]) nuovo[passo] = { il: adesso, da: utenteId }
            }
            return nuovo
          }

          if (!attuale) {
            if (credenzialiCifrate === undefined) {
              throw new BadRequestException({
                error: 'CREDENZIALI_OBBLIGATORIE',
                message: 'Le credenziali del conservatore sono obbligatorie alla creazione.',
              })
            }
            const creata = await tx.configurazioneConservazione.create({
              data: {
                tenantId,
                conservatore: dati.conservatore,
                ambiente: dati.ambiente,
                credenzialiCifrate,
                idArchivio: dati.idArchivio.trim(),
                classiDocumentali: (dati.classiDocumentali ?? {}) as Prisma.InputJsonValue,
                tipiAttivi: dati.tipiAttivi ?? [],
                responsabileNome: dati.responsabileNome ?? null,
                responsabileRuolo: dati.responsabileRuolo ?? null,
                onboarding: spunte({}) as Prisma.InputJsonValue,
                dataInizio: dati.dataInizio ? new Date(`${dati.dataInizio}T00:00:00.000Z`) : null,
              },
            })
            await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_CONFIGURAZIONE_CREATA', {
              conservatore: dati.conservatore,
              ambiente: dati.ambiente,
              credenzialiImpostate: true,
            })
            return {
              ...vista(await this.rileggi(tx, creata.id), disponibili),
              pacchettiAnnullati: 0,
            }
          }

          const cambiaConservatore = attuale.conservatore !== dati.conservatore
          const cambiaAmbiente = attuale.ambiente !== dati.ambiente
          const cambiaArchivio = attuale.id_archivio !== dati.idArchivio.trim()
          const sostituisceCredenziali = credenzialiCifrate !== undefined
          const cambiaConnessione =
            cambiaConservatore || cambiaAmbiente || cambiaArchivio || sostituisceCredenziali
          const tipiTolti =
            dati.tipiAttivi === undefined
              ? []
              : (attuale.tipi_attivi as TipoDocumentoConservazione[]).filter(
                  t => !dati.tipiAttivi!.includes(t)
                )

          const dataInizio =
            dati.dataInizio === undefined
              ? undefined
              : dati.dataInizio === null
                ? null
                : new Date(`${dati.dataInizio}T00:00:00.000Z`)
          const onboarding =
            dati.onboarding === undefined ? undefined : spunte(attuale.onboarding ?? {})

          const onboardingFinale = onboarding ?? attuale.onboarding ?? {}
          const dataInizioFinale =
            dati.dataInizio === undefined ? attuale.data_inizio : dati.dataInizio
          const ostacoli = ostacoliAlVersamento({
            onboarding: onboardingFinale,
            dataInizio: dataInizioFinale,
            tipiAttivi: dati.tipiAttivi ?? attuale.tipi_attivi,
            classiDocumentali: dati.classiDocumentali ?? attuale.classi_documentali,
          })
          // Invariante: acceso solo con verifica e requisiti completi. Se il PUT li toglie, si spegne qui.
          const spegneVersamento =
            attuale.versamento_attivo && (cambiaConnessione || ostacoli.length > 0)

          const motiviSpegnimento = [
            ...(cambiaConnessione ? ['CONNESSIONE_MODIFICATA'] : []),
            ...ostacoli.map(o => o.error),
          ]
          const campi: string[] = []
          if (cambiaConservatore) campi.push('conservatore')
          if (cambiaAmbiente) campi.push('ambiente')
          if (cambiaArchivio) campi.push('idArchivio')
          if (sostituisceCredenziali) campi.push('credenziali')
          const uguale = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
          if (
            dati.classiDocumentali !== undefined &&
            !uguale(dati.classiDocumentali, attuale.classi_documentali)
          )
            campi.push('classiDocumentali')
          if (
            dati.tipiAttivi !== undefined &&
            !uguale([...dati.tipiAttivi].sort(), [...attuale.tipi_attivi].sort())
          )
            campi.push('tipiAttivi')
          if (
            dati.responsabileNome !== undefined &&
            dati.responsabileNome !== attuale.responsabile_nome
          )
            campi.push('responsabileNome')
          if (
            dati.responsabileRuolo !== undefined &&
            dati.responsabileRuolo !== attuale.responsabile_ruolo
          )
            campi.push('responsabileRuolo')
          if (onboarding !== undefined && !uguale(onboarding, attuale.onboarding ?? {}))
            campi.push('onboarding')
          if (dati.dataInizio !== undefined && dati.dataInizio !== attuale.data_inizio)
            campi.push('dataInizio')
          if (campi.length === 0) return { ...vista(attuale, disponibili), pacchettiAnnullati: 0 }

          await tx.configurazioneConservazione.update({
            where: { id: attuale.id },
            data: {
              conservatore: dati.conservatore,
              ambiente: dati.ambiente,
              idArchivio: dati.idArchivio.trim(),
              ...(credenzialiCifrate !== undefined ? { credenzialiCifrate } : {}),
              ...(dati.classiDocumentali !== undefined
                ? { classiDocumentali: dati.classiDocumentali as Prisma.InputJsonValue }
                : {}),
              ...(dati.tipiAttivi !== undefined ? { tipiAttivi: dati.tipiAttivi } : {}),
              ...(dati.responsabileNome !== undefined
                ? { responsabileNome: dati.responsabileNome }
                : {}),
              ...(dati.responsabileRuolo !== undefined
                ? { responsabileRuolo: dati.responsabileRuolo }
                : {}),
              ...(onboarding !== undefined
                ? { onboarding: onboarding as Prisma.InputJsonValue }
                : {}),
              ...(dataInizio !== undefined ? { dataInizio } : {}),
              ...(cambiaConnessione ? { verificataIl: null, ultimoEsitoVerifica: null } : {}),
              ...(spegneVersamento ? { versamentoAttivo: false } : {}),
              versione: { increment: 1 },
            },
          })
          if (spegneVersamento) {
            await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO', {
              precedente: true,
              nuovo: false,
              motivo: motiviSpegnimento[0],
              motivi: motiviSpegnimento,
            })
          }

          // Classe documentale cambiata (o impostata per la prima volta): i pacchetti del tipo hanno la classe
          // vecchia nell'indice immutabile. Si guardano solo i tipi la cui classe e' davvero diversa.
          const tipiClasseCambiata =
            dati.classiDocumentali === undefined
              ? []
              : TIPI_DOCUMENTO_CONSERVAZIONE.filter(
                  t =>
                    (dati.classiDocumentali![t] ?? null) !==
                    ((attuale.classi_documentali ?? {})[t] ?? null)
                )
          const annullati = await this.annullaPacchettiInAttesa(
            tx,
            tenantId,
            utenteId,
            attuale.ambiente as AmbienteConservazione,
            [
              ...(cambiaConservatore
                ? [{ motivo: 'CAMBIO_CONSERVATORE' as const, tipi: null }]
                : []),
              ...(cambiaAmbiente ? [{ motivo: 'CAMBIO_AMBIENTE' as const, tipi: null }] : []),
              ...(cambiaArchivio ? [{ motivo: 'CAMBIO_ARCHIVIO' as const, tipi: null }] : []),
              ...(tipiTolti.length > 0
                ? [{ motivo: 'TIPO_DISATTIVATO' as const, tipi: tipiTolti }]
                : []),
              ...(tipiClasseCambiata.length > 0
                ? [{ motivo: 'CAMBIO_CLASSE' as const, tipi: [...tipiClasseCambiata] }]
                : []),
            ]
          )

          if (sostituisceCredenziali) {
            await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_CREDENZIALI_SOSTITUITE', {})
          }
          await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_CONFIGURAZIONE_MODIFICATA', {
            campi,
            versamentoSpento: spegneVersamento,
            pacchettiAnnullati: annullati,
          })
          return {
            ...vista(await this.rileggi(tx, attuale.id), disponibili),
            pacchettiAnnullati: annullati,
          }
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
        .catch(err => this.traduci(err))
    )
  }

  /**
   * Prova la configurazione con il conservatore (nessun versamento). Se riesce, `verificata_il` si
   * imposta; se fallisce si azzera e `versamento_attivo` si spegne. La chiamata di rete sta FUORI dalla
   * transazione; la scrittura e' condizionata alla versione letta prima.
   */
  async verifica(
    tenantId: string,
    utenteId: string
  ): Promise<{
    esito: EsitoVerificaConservatore
    configurazione: ConfigurazioneConservazioneVista
  }> {
    this.chiaveObbligatoria()
    const { riga, titolare } = await nelContestoTenant(tenantId, async () => {
      const righe = await this.prisma.$queryRaw<RigaConfigurazione[]>`
        SELECT ${COLONNE} FROM "configurazioni_conservazione" WHERE tenant_id = ${tenantId}::uuid`
      if (!righe[0]) throw assente()
      const t = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { partitaIva: true, codiceFiscale: true },
      })
      return {
        riga: righe[0],
        titolare: {
          partitaIva: t?.partitaIva ?? '',
          codiceFiscale: t?.codiceFiscale ?? t?.partitaIva ?? '',
        },
      }
    })

    const conservatore = this.trovaConservatore(riga.conservatore)
    const credenziali = this.decifraCredenziali(riga.credenziali_cifrate)
    const grezzo = await conservatore.verifica(
      {
        ambiente: riga.ambiente as AmbienteConservazione,
        credenziali,
        idArchivio: riga.id_archivio,
      },
      titolare
    )
    const dettaglio = ripulisciDettaglio(grezzo.dettaglio, credenziali)
    const esito: EsitoVerificaConservatore = { ok: grezzo.ok, dettaglio }
    const disponibili = this.registro.codiciDisponibili()

    return nelContestoTenant(tenantId, () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          const aggiornate = await tx.configurazioneConservazione.updateMany({
            where: { id: riga.id, versione: riga.versione },
            data: {
              verificataIl: esito.ok ? new Date() : null,
              ultimoEsitoVerifica: dettaglio,
              ...(esito.ok ? {} : { versamentoAttivo: false }),
              versione: { increment: 1 },
            },
          })
          if (aggiornate.count === 0) throw versioneSuperata()
          if (!esito.ok && riga.versamento_attivo) {
            await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO', {
              precedente: true,
              nuovo: false,
              motivo: 'VERIFICA_FALLITA',
            })
          }
          await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_CONFIGURAZIONE_VERIFICATA', {
            ok: esito.ok,
            conservatore: riga.conservatore,
            ambiente: riga.ambiente,
          })
          return {
            esito,
            configurazione: vista(await this.rileggi(tx, riga.id), disponibili),
          }
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
        .catch(err => this.traduci(err))
    )
  }

  /**
   * Accende o spegne `versamento_attivo`. Accendere esige una verifica riuscita (409 `NON_VERIFICATA`)
   * e la checklist di onboarding completa (409 `ONBOARDING_INCOMPLETO`).
   */
  async impostaVersamentoAttivo(
    tenantId: string,
    utenteId: string,
    dati: { attivo: boolean; versione: number }
  ): Promise<ConfigurazioneConservazioneVista> {
    const disponibili = this.registro.codiciDisponibili()
    return nelContestoTenant(tenantId, () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          const righe = await tx.$queryRaw<RigaConfigurazione[]>`
            SELECT ${COLONNE} FROM "configurazioni_conservazione"
            WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`
          const attuale = righe[0]
          if (!attuale) throw assente()
          if (attuale.versione !== dati.versione) throw versioneSuperata()
          if (dati.attivo) {
            if (attuale.verificata_il === null) {
              throw new ConflictException({
                error: 'NON_VERIFICATA',
                message:
                  'Verifica la connessione con il conservatore prima di attivare il versamento.',
              })
            }
            const ostacolo = ostacoloAlVersamento({
              onboarding: attuale.onboarding,
              dataInizio: attuale.data_inizio,
              tipiAttivi: attuale.tipi_attivi,
              classiDocumentali: attuale.classi_documentali,
            })
            if (ostacolo) {
              const corpo = {
                error: ostacolo.error,
                message: ostacolo.message,
                details: ostacolo.details,
              }
              throw ostacolo.stato === 422
                ? new UnprocessableEntityException(corpo)
                : new ConflictException(corpo)
            }
          }
          if (attuale.versamento_attivo === dati.attivo) return vista(attuale, disponibili)
          await tx.configurazioneConservazione.update({
            where: { id: attuale.id },
            data: { versamentoAttivo: dati.attivo, versione: { increment: 1 } },
          })
          await this.audit(tx, tenantId, utenteId, 'CONSERVAZIONE_VERSAMENTO_ATTIVO_MODIFICATO', {
            precedente: attuale.versamento_attivo,
            nuovo: dati.attivo,
          })
          return vista(await this.rileggi(tx, attuale.id), disponibili)
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
        .catch(err => this.traduci(err))
    )
  }

  /**
   * Annulla (D5) i pacchetti DA_VERSARE, un motivo per volta nell'ordine ricevuto: ogni pacchetto
   * prende il PRIMO motivo che lo riguarda (un `UPDATE` successivo non vede piu' i gia' annullati).
   * Solo quelli dell'ambiente di PARTENZA (la configurazione prima del PUT): un pacchetto dell'altro ambiente
   * (per esempio uno preparato quando la configurazione era li') non e' toccato da un cambio verso quell'ambiente.
   * `tipi` null = tutti i tipi. Scrive l'evento `ANNULLATO` per ciascuno. Ritorna quanti ne ha annullati.
   */
  private async annullaPacchettiInAttesa(
    tx: Prisma.TransactionClient,
    tenantId: string,
    utenteId: string,
    ambientePartenza: AmbienteConservazione,
    cause: { motivo: MotivoAnnullamento; tipi: TipoDocumentoConservazione[] | null }[]
  ): Promise<number> {
    let totale = 0
    for (const { motivo, tipi } of cause) {
      const filtroTipo =
        tipi === null ? Prisma.empty : Prisma.sql`AND tipo_documento::text = ANY(${tipi}::text[])`
      const annullati = await tx.$queryRaw<{ id: string }[]>`
        UPDATE "pacchetti_conservazione"
        SET stato = 'ANNULLATO', motivo_annullamento = ${motivo},
            versione_riga = versione_riga + 1, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND stato = 'DA_VERSARE'
          AND ambiente = ${ambientePartenza} ${filtroTipo}
        RETURNING id::text AS id`
      if (annullati.length === 0) continue
      await tx.eventoPacchettoConservazione.createMany({
        data: annullati.map(p => ({
          tenantId,
          pacchettoId: p.id,
          tipo: 'ANNULLATO',
          statoDa: 'DA_VERSARE' as const,
          statoA: 'ANNULLATO' as const,
          codice: motivo,
          messaggio: 'Annullato per modifica della configurazione',
          utenteId,
        })),
      })
      totale += annullati.length
    }
    return totale
  }

  /** Credenziali in chiaro per l'uso interno (verifica, versamento). Mai esposte dall'API e mai loggate. */
  private decifraCredenziali(cifrate: string): CredenzialiConservatore {
    const chiave = this.chiaveObbligatoria()
    try {
      return JSON.parse(
        decifraSegreto(cifrate, chiave, VARIABILE_CHIAVE_CIFRATURA_CONSERVAZIONE)
      ) as CredenzialiConservatore
    } catch {
      throw new ConflictException({
        error: 'CONSERVAZIONE_CREDENZIALI_NON_DECIFRABILI',
        message:
          'Le credenziali salvate non sono leggibili (chiave cambiata o dati alterati): reinseriscile.',
      })
    }
  }

  private trovaConservatore(codice: string) {
    try {
      return this.registro.trova(codice)
    } catch (e) {
      if (e instanceof ConservatoreNonDisponibileError) {
        throw new ConflictException({ error: 'CONSERVATORE_NON_DISPONIBILE', message: e.message })
      }
      throw e
    }
  }

  private validaDati(d: DatiConfigurazioneConservazione): void {
    const errori: { campo: string; messaggio: string }[] = []
    const errore = (campo: string, messaggio: string) => errori.push({ campo, messaggio })
    if (!(CODICI_CONSERVATORE as readonly string[]).includes(d.conservatore))
      errore('conservatore', 'Conservatore non valido.')
    if (!(AMBIENTI_CONSERVAZIONE as readonly string[]).includes(d.ambiente))
      errore('ambiente', 'Ambiente non valido.')
    if (!eNonVuota(d.idArchivio) || d.idArchivio.trim().length > MAX_LUNGHEZZA_ARCHIVIO)
      errore('idArchivio', 'Id archivio non valido.')
    if (d.credenziali !== undefined) {
      const voci = eOggetto(d.credenziali) ? Object.entries(d.credenziali) : []
      if (
        voci.length === 0 ||
        voci.length > MAX_CHIAVI_CREDENZIALI ||
        voci.some(([k, v]) => !eNonVuota(k) || !eNonVuota(v) || v.length > MAX_LUNGHEZZA_VALORE)
      )
        errore('credenziali', 'Credenziali non valide.')
    }
    if (d.classiDocumentali !== undefined) {
      const voci = eOggetto(d.classiDocumentali) ? Object.entries(d.classiDocumentali) : null
      if (
        voci === null ||
        voci.some(
          ([k, v]) =>
            !(TIPI_DOCUMENTO_CONSERVAZIONE as readonly string[]).includes(k) ||
            !eNonVuota(v) ||
            v.length > MAX_LUNGHEZZA_CLASSE
        )
      )
        errore('classiDocumentali', 'Classi documentali non valide.')
    }
    if (d.tipiAttivi !== undefined) {
      if (
        !Array.isArray(d.tipiAttivi) ||
        d.tipiAttivi.some(t => !(TIPI_DOCUMENTO_CONSERVAZIONE as readonly string[]).includes(t)) ||
        new Set(d.tipiAttivi).size !== d.tipiAttivi.length
      )
        errore('tipiAttivi', 'Tipi di documento non validi.')
    }
    for (const campo of ['responsabileNome', 'responsabileRuolo'] as const) {
      const v = d[campo]
      if (v !== undefined && v !== null && (!eNonVuota(v) || v.length > MAX_LUNGHEZZA_RESPONSABILE))
        errore(campo, 'Valore non valido.')
    }
    if (d.onboarding !== undefined) {
      if (
        !eOggetto(d.onboarding) ||
        Object.entries(d.onboarding).some(
          ([p, f]) =>
            !(PASSI_ONBOARDING_CONSERVAZIONE as readonly string[]).includes(p) ||
            typeof f !== 'boolean'
        )
      )
        errore(
          'onboarding',
          `Passi di onboarding non validi. Ammessi: ${PASSI_ONBOARDING_CONSERVAZIONE.join(', ')}.`
        )
    }
    if (d.dataInizio !== undefined && d.dataInizio !== null) {
      if (!eDataIso(d.dataInizio)) errore('dataInizio', 'Data di inizio non valida (AAAA-MM-GG).')
    }
    if (errori.length > 0) {
      throw new BadRequestException({
        error: 'CONFIGURAZIONE_CONSERVAZIONE_NON_VALIDA',
        message: errori.map(e => e.messaggio),
        details: { errori },
      })
    }
    // Il registro rifiuta il fake in produzione; `aruba` si puo' preparare (409 solo alla verifica).
    if (d.conservatore === 'fake') this.trovaConservatore(d.conservatore)
  }

  /** D3: dall'inizio dell'anno in corso a oggi, in Europe/Rome. */
  private validaIntervalloDataInizio(dataInizio: string): void {
    const oggi = dataRoma(this.adesso())
    const inizioAnno = `${oggi.slice(0, 4)}-01-01`
    if (dataInizio >= inizioAnno && dataInizio <= oggi) return
    const messaggio = `La data di inizio deve essere compresa tra l’inizio dell’anno in corso (${inizioAnno}) e oggi (${oggi}).`
    throw new BadRequestException({
      error: 'CONFIGURAZIONE_CONSERVAZIONE_NON_VALIDA',
      message: [messaggio],
      details: { errori: [{ campo: 'dataInizio', messaggio }] },
    })
  }

  private async rileggi(tx: Prisma.TransactionClient, id: string): Promise<RigaConfigurazione> {
    const righe = await tx.$queryRaw<RigaConfigurazione[]>`
      SELECT ${COLONNE} FROM "configurazioni_conservazione" WHERE id = ${id}::uuid`
    return righe[0]
  }

  private audit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
    action: string,
    metadata: Record<string, unknown>
  ) {
    return tx.activityLog.create({
      data: {
        tenantId,
        userId,
        action,
        description: 'Configurazione della conservazione',
        metadata: metadata as Prisma.InputJsonValue,
      },
    })
  }

  private traduci(err: unknown): never {
    // Due prime configurazioni insieme (versione 0): l'unico del tenant fa perdere la seconda.
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') throw versioneSuperata()
      // Lock timeout (per esempio C5 tiene la configurazione FOR SHARE), deadlock, transazione scaduta.
      const codiceDb = (err.meta as { code?: unknown } | undefined)?.code
      if (
        err.code === 'P2028' ||
        err.code === 'P2034' ||
        codiceDb === '40P01' ||
        codiceDb === '55P03'
      ) {
        throw new ConflictException({
          error: 'OPERAZIONE_CONCORRENTE',
          message: 'Un’altra operazione sta usando la configurazione: riprova tra poco.',
        })
      }
    }
    throw err
  }
}
