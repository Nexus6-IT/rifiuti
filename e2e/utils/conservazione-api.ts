import { expect } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { creaFirInStato, type Anagrafiche } from './fir-api'
import { chiama, chiamaBinario, ok } from './legami-api'

/**
 * Supporto API e database per gli e2e della conservazione (conservatore `fake`, piano C11).
 *
 * L'esito del fake dipende dall'ULTIMO carattere dell'identificativo dell'archivio:
 *   `0` (o altro) = accettato, e il rapporto arriva alla seconda lettura dello stato;
 *   `1` = rifiutato; `4` = incerto e non trovato dalla ricerca.
 * Il backend dell'e2e deve girare con `CONSERVAZIONE_VERSAMENTI_ATTIVI=true` e con
 * `CONSERVAZIONE_CREDENTIAL_ENC_KEY` (passo «Avvia il backend» della CI): senza, le rotte rispondono
 * con un errore chiaro e nessun pacchetto parte.
 */

export type StatoPacchetto =
  | 'DA_VERSARE'
  | 'IN_VERSAMENTO'
  | 'INCERTO'
  | 'VERSATO'
  | 'CONSERVATO'
  | 'RIFIUTATO'
  | 'ERRORE_VERSAMENTO'
  | 'ANNULLATO'

export interface PacchettoApi {
  id: string
  ambiente: 'TEST' | 'PRODUZIONE'
  tipo: 'REGISTRO' | 'FIR' | 'FATTURA'
  chiaveNaturale: string
  versione: number
  sostituisceId: string | null
  stato: StatoPacchetto
  motivoAnnullamento: string | null
  ultimoErroreCodice: string | null
  idVersamento: string | null
  rapportoPresente: boolean
  rapportoCorrisponde: boolean | null
  indiceSha256?: string
  eventi?: { tipo: string; codice: string | null }[]
}

export interface ConfigurazioneApi {
  ambiente: 'TEST' | 'PRODUZIONE'
  idArchivio: string
  versamentoAttivo: boolean
  verificataIl: string | null
  versione: number
  pacchettiAnnullati?: number
}

export const PASSI_ONBOARDING = [
  'CONTRATTO_CONSERVATORE',
  'ATTO_NOMINA_RESPONSABILE',
  'CLASSI_DOCUMENTALI_CONFIGURATE',
  'DPA_ACCETTATO',
] as const

/**
 * La conservazione e' un modulo AGGIUNTIVO A PAGAMENTO: non e' in nessun piano, nemmeno ENTERPRISE. Per l'azienda di
 * test si accende con `featureFlags` (lo stesso meccanismo dei «moduli aggiunti» dell'amministrazione aziende).
 */
export async function abilitaModuloConservazione(
  owner: PrismaClient,
  tenantId: string
): Promise<void> {
  const t = await owner.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { featureFlags: true },
  })
  const flag = Array.isArray(t.featureFlags) ? (t.featureFlags as string[]) : []
  await owner.tenant.update({
    where: { id: tenantId },
    data: { featureFlags: Array.from(new Set([...flag, 'conservazione'])) },
  })
}

/** Identificativo di archivio unico per run; l'ultimo carattere sceglie lo scenario del fake. */
export function idArchivio(unico: string, scenario: '0' | '1' | '4'): string {
  return `arch-e2e-${unico}-${scenario}`
}

/** Primo giorno dell'anno in corso (fuso italiano): la `dataInizio` ammessa piu' ampia. */
export function inizioAnno(): string {
  const oggi = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date())
  return `${oggi.slice(0, 4)}-01-01`
}

export function leggiConfigurazione(token: string) {
  return ok<ConfigurazioneApi>('GET', '/conservazione/configurazione', token)
}

/** Crea (versione 0) la configurazione `fake` dell'azienda del token; i FIR sono l'unico tipo attivo. */
export async function creaConfigurazione(
  token: string,
  archivio: string,
  opzioni: { onboardingCompleto?: boolean } = {}
): Promise<ConfigurazioneApi> {
  return ok<ConfigurazioneApi>('PUT', '/conservazione/configurazione', token, {
    conservatore: 'fake',
    ambiente: 'TEST',
    idArchivio: archivio,
    credenziali: { utente: 'utente-e2e', password: 'password-e2e' },
    tipiAttivi: ['FIR'],
    classiDocumentali: { FIR: 'CLASSE_FIR_E2E' },
    responsabileNome: 'Responsabile di prova',
    responsabileRuolo: 'Responsabile della conservazione',
    dataInizio: inizioAnno(),
    onboarding: opzioni.onboardingCompleto
      ? Object.fromEntries(PASSI_ONBOARDING.map(p => [p, true]))
      : undefined,
    versione: 0,
  })
}

/** Cambia ambiente e/o archivio lasciando il resto (credenziali comprese) com'e'. */
export async function cambiaConfigurazione(
  token: string,
  cambio: { ambiente?: 'TEST' | 'PRODUZIONE'; idArchivio?: string }
): Promise<ConfigurazioneApi> {
  const attuale = await leggiConfigurazione(token)
  return ok<ConfigurazioneApi>('PUT', '/conservazione/configurazione', token, {
    conservatore: 'fake',
    ambiente: cambio.ambiente ?? attuale.ambiente,
    idArchivio: cambio.idArchivio ?? attuale.idArchivio,
    versione: attuale.versione,
  })
}

/** Verifica la connessione e accende il versamento (la checklist deve essere gia' completa). */
export async function verificaEAttiva(token: string): Promise<ConfigurazioneApi> {
  const v = await ok<{ esito: { ok: boolean }; configurazione: ConfigurazioneApi }>(
    'POST',
    '/conservazione/configurazione/verifica',
    token,
    {}
  )
  expect(v.esito.ok, 'verifica del conservatore fake').toBe(true)
  return ok<ConfigurazioneApi>('PATCH', '/conservazione/configurazione/versamento-attivo', token, {
    attivo: true,
    versione: v.configurazione.versione,
  })
}

export async function spegniVersamento(token: string): Promise<ConfigurazioneApi> {
  const attuale = await leggiConfigurazione(token)
  return ok<ConfigurazioneApi>('PATCH', '/conservazione/configurazione/versamento-attivo', token, {
    attivo: false,
    versione: attuale.versione,
  })
}

export async function elencoPacchetti(token: string, filtri = ''): Promise<PacchettoApi[]> {
  const r = await ok<{ elementi: PacchettoApi[] }>(
    'GET',
    `/conservazione/pacchetti?dimensione=100${filtri}`,
    token
  )
  return r.elementi
}

export function dettaglioPacchetto(token: string, id: string) {
  return ok<PacchettoApi>('GET', `/conservazione/pacchetti/${id}`, token)
}

export interface EsitoPrepara {
  creati: number
  saltati: Record<string, number>
}

export function preparaOra(token: string) {
  return ok<EsitoPrepara>('POST', '/conservazione/pacchetti/prepara', token, {})
}

/** Pacchetto della chiave naturale indicata (versione piu' alta) nell'ambiente indicato. */
export async function pacchettoDi(
  token: string,
  firId: string,
  xfirId: string,
  ambiente: 'TEST' | 'PRODUZIONE' = 'TEST'
): Promise<PacchettoApi[]> {
  const chiave = `FIR:formulario:${firId}:${xfirId}`
  const tutti = await elencoPacchetti(token, `&ambiente=${ambiente}`)
  return tutti.filter(p => p.chiaveNaturale === chiave).sort((a, b) => a.versione - b.versione)
}

/**
 * Attende (senza dormire a tempo fisso) che `condizione` sia vera sull'elenco dei pacchetti; usa i
 * job del backend (versamento: ogni minuto), quindi i tempi sono dell'ordine dei minuti.
 */
export async function attendiPacchetti(
  token: string,
  condizione: (elenco: PacchettoApi[]) => boolean,
  descrizione: string,
  timeoutMs = 150_000
): Promise<PacchettoApi[]> {
  const fine = Date.now() + timeoutMs
  let ultimo: PacchettoApi[] = []
  for (;;) {
    ultimo = await elencoPacchetti(token)
    if (condizione(ultimo)) return ultimo
    if (Date.now() > fine) {
      throw new Error(
        `Timeout in attesa di: ${descrizione}. Stati: ${ultimo
          .map(p => `${p.ambiente}/v${p.versione}/${p.stato}`)
          .join(', ')}`
      )
    }
    await new Promise(r => setTimeout(r, 4_000))
  }
}

export interface FirConcluso {
  firId: string
  xfirId: string
  contenuto: Buffer
  sha256: string
}

/**
 * Un formulario CONSEGNATO (via API) con stato presso l'ente `Accettato` e il suo xFIR (ZIP finto, ma
 * con impronta coerente), scritti col client del proprietario: il flusso RENTRI vero non gira nell'e2e.
 * Le partite IVA sono fisse: il ruolo dell'azienda nel metadato e' `INTERMEDIARIO`, che non interessa qui.
 */
export async function creaFirConcluso(
  owner: PrismaClient,
  token: string,
  tenantId: string,
  anagrafiche: Anagrafiche
): Promise<FirConcluso> {
  const fir = await creaFirInStato(token, anagrafiche, 'CONSEGNATO')
  await owner.$executeRawUnsafe(
    `UPDATE firs SET rentri_numero_fir = $2,
        rentri_stato_formulario = 'Accettato'::rentri_stato_formulario,
        producer_partita_iva = '11111111111',
        carrier_partita_iva = '22222222222',
        receiver_partita_iva = '33333333333'
     WHERE id = $1::uuid`,
    fir.id,
    `FIR E2E ${randomUUID().slice(0, 8).toUpperCase()}`
  )
  const contenuto = Buffer.from(`PK-xfir-e2e-${randomUUID()}`, 'utf8')
  const sha256 = createHash('sha256').update(contenuto).digest('hex')
  const [riga] = await owner.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO fir_xfir_rentri
       (tenant_id, fir_id, numero_fir, contenuto, sha256, dimensione, nome_file, stato_formulario, origine)
     VALUES ($1::uuid, $2::uuid, 'NUM-XFIR-E2E', $3, $4, $5::int, 'fir.zip', 'Accettato', 'AUTOMATICO')
     RETURNING id::text AS id`,
    tenantId,
    fir.id,
    contenuto,
    sha256,
    contenuto.length
  )
  return { firId: fir.id, xfirId: riga.id, contenuto, sha256 }
}

/** Scarica un allegato del pacchetto (`indice` o `rapporto`): stato, tipo e byte. */
export async function scaricaAllegato(token: string, id: string, quale: 'indice' | 'rapporto') {
  const r = await chiamaBinario('GET', `/conservazione/pacchetti/${id}/${quale}`, token)
  return {
    stato: r.stato,
    tipo: r.headers.get('content-type') ?? '',
    sha256: createHash('sha256').update(r.corpo).digest('hex'),
    byte: r.corpo,
  }
}

export { chiama }
