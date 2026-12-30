import { createHash } from 'crypto'

/**
 * Registro locale delle copie del FIR CARTACEO presso l'ente (FIR in viaggio, P11). Il trasportatore carica la
 * scansione; l'ente la rende disponibile a produttore, trasportatori e intermediari, che ne confermano o ne
 * respingono la presa in carico. Il documento non si conserva qui (solo nome, tipo, dimensione e impronta): si
 * scarica dall'ente quando serve. `firId` e' nullo se il formulario non e' in WasteFlow.
 */

/** `CARICATA`: l'abbiamo caricata noi (trasportatore). `RICEVUTA`: l'ente l'ha resa disponibile a noi. */
export type VersoCopiaCartacea = 'CARICATA' | 'RICEVUTA'

export type RuoloCopiaCartacea = 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'

/**
 * `CARICATA`: caricata da noi. `DA_CONFERMARE`: ricevuta e non ancora decisa. `CONFERMATA`: presa visione data (da noi
 * o letta dall'ente). `RESPINTA`: respinta da noi (l'ente non la considera confermata).
 */
export type StatoCopiaCartacea = 'CARICATA' | 'DA_CONFERMARE' | 'CONFERMATA' | 'RESPINTA'

export type MimeCopiaCartacea = 'application/pdf' | 'image/jpeg' | 'image/png'

/** Nome del ruolo nel contratto (`RuoloConfermaCopiaCartacea`). */
export type RuoloContrattoCartacea = 'Produttore' | 'Trasportatore' | 'Intermediario'

export function ruoloCartaceaPerContratto(ruolo: RuoloCopiaCartacea): RuoloContrattoCartacea {
  switch (ruolo) {
    case 'PRODUTTORE':
      return 'Produttore'
    case 'TRASPORTATORE':
      return 'Trasportatore'
    default:
      return 'Intermediario'
  }
}

/**
 * Come sappiamo che la copia presso l'ente e' il file di cui abbiamo l'impronta: `ESITO_INVIO` = lo dice l'esito del
 * nostro invio; `ELENCO_ENTE` = una persona l'ha riconosciuta nell'elenco dell'ente, che non espone il file.
 */
export type ProvenienzaCopiaCartacea = 'ESITO_INVIO' | 'ELENCO_ENTE'

export interface CopiaCartaceaRentri {
  id: string
  tenantId: string
  firId: string | null
  numeroFir: string
  verso: VersoCopiaCartacea
  ruolo: RuoloCopiaCartacea
  stato: StatoCopiaCartacea
  /** Identificativo della copia presso l'ente. */
  identificativoEnte: string
  numIscrSito: string | null
  nomeFile: string | null
  mime: MimeCopiaCartacea | null
  dimensioneByte: number | null
  sha256: string | null
  /** `null` = non noto (righe vecchie, copie ricevute, invii senza esito). */
  provenienza: ProvenienzaCopiaCartacea | null
  dataEmissione: Date | null
  produttoreDenominazione: string | null
  caricataIl: Date | null
  confermataIl: Date | null
  rilevataIl: Date
  aggiornataIl: Date
}

/**
 * Prefisso dell'identificativo provvisorio di un invio di cui non si conosce (ancora) l'esito: la riga nasce PRIMA del
 * POST (prenotazione) e resta se l'esito e' incerto, perche' l'ente potrebbe avere acquisito la copia.
 */
export const PREFISSO_ESITO_INCERTO = 'incerta:'

export function eEsitoIncerto(c: { identificativoEnte: string }): boolean {
  return c.identificativoEnte.startsWith(PREFISSO_ESITO_INCERTO)
}

/**
 * Un invio partito e senza esito noto. Una riga provvisoria con `caricataIl` nullo e' invece una prenotazione liberata
 * (rifiuto certo dell'ente): la tabella non ammette DELETE.
 */
export function eInvioInSospeso(c: {
  identificativoEnte: string
  caricataIl: Date | null
}): boolean {
  return eEsitoIncerto(c) && c.caricataIl !== null
}

/**
 * Identificativo provvisorio dell'invio di un file per un numero FIR da un'unita' locale. Il numero ne fa parte: la
 * stessa scansione puo' valere per piu' FIR, e ognuno ha la sua prenotazione. Il tentativo incerto della stessa
 * scansione dalla stessa unita' (anche col vecchio formato, solo impronta) si riusa, come la sua riga liberata. Da
 * un'altra unita' nasce una riga nuova: finche' l'esito del primo invio e' ignoto, la sua unita' va riletta. Di
 * un'altra unita' si riusa solo la riga liberata con l'identificativo base: le altre hanno l'unita' nel nome.
 */
export function identificativoProvvisorio(
  copie: readonly Pick<
    CopiaCartaceaRentri,
    'identificativoEnte' | 'sha256' | 'numIscrSito' | 'caricataIl'
  >[],
  richiesta: Pick<RichiestaInvioCopia, 'sha256' | 'numeroFir' | 'numIscrSito'>
): string {
  const mie = copie.filter(c => eEsitoIncerto(c) && c.sha256 === richiesta.sha256)
  const stessaUnita = mie.find(c => c.numIscrSito === richiesta.numIscrSito)
  if (stessaUnita) return stessaUnita.identificativoEnte
  const conImpronta = (impronta: string): string =>
    `${PREFISSO_ESITO_INCERTO}${impronta.slice(0, 32)}:${richiesta.numeroFir}`
  const base = conImpronta(richiesta.sha256)
  const rigaBase = copie.find(c => c.identificativoEnte === base)
  if (!rigaBase || rigaBase.caricataIl === null) return base
  return conImpronta(
    createHash('sha256').update(`${richiesta.sha256}|${richiesta.numIscrSito}`).digest('hex')
  )
}

/** Cio' che serve a prenotare l'invio di una scansione all'ente. */
export interface RichiestaInvioCopia {
  firId: string | null
  numeroFir: string
  sha256: string
  numIscrSito: string
  nomeFile: string
  mime: MimeCopiaCartacea
  dimensioneByte: number
  dataEmissione: Date
  produttoreDenominazione: string
  /** Quanto un invio senza esito blocca gli altri dello stesso FIR. */
  margineMs: number
  /** `true` = una persona ha confermato l'invio sapendo che un tentativo precedente e' senza esito. */
  nuovoInvioConfermato?: boolean
  /** `true` = una persona ha confermato l'invio anche se una copia e' gia' registrata (mai se e' certo questo file). */
  ancheSeRegistrata?: boolean
}

export interface PrenotazioneInvio {
  identificativo: string
  numeroFir: string
  presaIl: Date
  /** Quando era partito il tentativo incerto precedente dello stesso file, se c'era. */
  precedente: Date | null
  /** La sede che la riga aveva prima di questa prenotazione, se la riga c'era. */
  sedePrecedente: string | null
}

export type EsitoPrenotazioneInvio =
  | { esito: 'PRENOTATA'; prenotazione: PrenotazioneInvio }
  /** Questo stesso file e' gia' registrato con l'identificativo dell'ente. */
  | { esito: 'GIA_REGISTRATA'; copia: CopiaCartaceaRentri }
  /** C'e' una copia registrata con un altro file e nessuno ha confermato di volerne un'altra. */
  | { esito: 'ALTRA_COPIA_REGISTRATA' }
  /** Un invio per lo stesso FIR e' in atto o dall'esito incerto da poco: `invio` e' l'ultimo partito. */
  | { esito: 'INVIO_IN_SOSPESO'; invio: CopiaCartaceaRentri }
  /** Margine passato e ancora nessun esito: senza la conferma di una persona non si invia. */
  | { esito: 'DOPPIONE_DA_CONFERMARE'; invio: CopiaCartaceaRentri }

/** La decisione di {@link ICopieCartaceeRentriRepository.prenotaInvio} sulle copie `CARICATA` del numero FIR. */
export function valutaPrenotazioneInvio(
  copie: readonly CopiaCartaceaRentri[],
  richiesta: Pick<
    RichiestaInvioCopia,
    'sha256' | 'margineMs' | 'nuovoInvioConfermato' | 'ancheSeRegistrata'
  >,
  adesso: Date
): Exclude<EsitoPrenotazioneInvio, { esito: 'PRENOTATA' }> | null {
  const certe = copie.filter(c => !eEsitoIncerto(c))
  const { ancheSeRegistrata } = richiesta
  const stessa = certe.find(
    c => c.sha256 === richiesta.sha256 && (c.provenienza === 'ESITO_INVIO' || !ancheSeRegistrata)
  )
  if (stessa) return { esito: 'GIA_REGISTRATA', copia: stessa }
  if (!ancheSeRegistrata && certe.length > 0) return { esito: 'ALTRA_COPIA_REGISTRATA' }
  // Anche un ALTRO file: finche' non se ne conosce l'esito non si saprebbe a quale dei due attribuire la copia.
  const partitoIl = (c: CopiaCartaceaRentri): number => c.caricataIl?.getTime() ?? 0
  const [ultimo] = copie.filter(eInvioInSospeso).sort((a, b) => partitoIl(b) - partitoIl(a))
  if (!ultimo) return null
  if (adesso.getTime() - partitoIl(ultimo) < richiesta.margineMs) {
    return { esito: 'INVIO_IN_SOSPESO', invio: ultimo }
  }
  return richiesta.nuovoInvioConfermato ? null : { esito: 'DOPPIONE_DA_CONFERMARE', invio: ultimo }
}

export interface NuovaCopiaCartacea {
  /** Identificativo provvisorio da sostituire con quello vero dell'ente (stessa riga, nessun duplicato). */
  sostituisceIdentificativo?: string
  firId?: string | null
  numeroFir: string
  verso: VersoCopiaCartacea
  ruolo: RuoloCopiaCartacea
  stato: StatoCopiaCartacea
  identificativoEnte: string
  numIscrSito?: string | null
  nomeFile?: string | null
  mime?: MimeCopiaCartacea | null
  dimensioneByte?: number | null
  sha256?: string | null
  provenienza?: ProvenienzaCopiaCartacea
  dataEmissione?: Date | null
  produttoreDenominazione?: string | null
  caricataIl?: Date | null
  confermataIl?: Date | null
}

/** Chi ha deciso la registrazione e perche'. Mai il file, il suo nome o i soggetti. */
export interface TracciaRegistrazione {
  userId: string | null
  action: string
  description: string
  metadata: Record<string, string | string[]>
}

export interface FiltriCopieCartacee {
  verso?: VersoCopiaCartacea
  stato?: StatoCopiaCartacea
  numeroFir?: string
}

/**
 * Una copia riconosciuta nell'elenco non riscrive quella registrata intanto da un'altra richiesta: ne' se l'ha
 * confermata l'esito del nostro invio, ne' se un'altra persona l'ha riconosciuta per un altro file.
 */
export function adozioneSuperata(
  esistente: { provenienza: string | null; sha256: string | null } | null | undefined,
  dati: Pick<NuovaCopiaCartacea, 'provenienza' | 'sha256'>
): boolean {
  if (dati.provenienza !== 'ELENCO_ENTE') return false
  return (
    esistente?.provenienza === 'ESITO_INVIO' ||
    (esistente?.provenienza === 'ELENCO_ENTE' && esistente.sha256 !== dati.sha256)
  )
}

/**
 * Stato e data di conferma dopo una scrittura: una decisione dell'utente (`CONFERMATA`/`RESPINTA`) non la cancella
 * una lettura dell'ente che mostra la copia ancora «da confermare» (l'ente non distingue una copia respinta da una mai
 * vista); una lettura che mostra la presa visione (`CONFERMATA`) invece prevale. La data di conferma c'e' se e solo se
 * lo stato e' `CONFERMATA` (CHECK `conferma_coerente`).
 */
export function risolviStatoCopiaCartacea(
  esistente: { stato: StatoCopiaCartacea; confermataIl: Date | null } | null | undefined,
  dati: { stato: StatoCopiaCartacea; confermataIl?: Date | null }
): { stato: StatoCopiaCartacea; confermataIl: Date | null } {
  const mantieni =
    !!esistente &&
    dati.stato === 'DA_CONFERMARE' &&
    (esistente.stato === 'CONFERMATA' || esistente.stato === 'RESPINTA')
  const stato = mantieni ? (esistente as { stato: StatoCopiaCartacea }).stato : dati.stato
  if (stato !== 'CONFERMATA') return { stato, confermataIl: null }
  return {
    stato,
    confermataIl: (mantieni ? null : dati.confermataIl) ?? esistente?.confermataIl ?? new Date(),
  }
}

export abstract class ICopieCartaceeRentriRepository {
  /**
   * Scrive la copia (una per identificativo dell'ente, verso e ruolo): la crea o ne aggiorna stato e dati. Vedi
   * {@link risolviStatoCopiaCartacea} per cio' che una lettura dell'ente non puo' sovrascrivere.
   * La traccia, se c'e', si scrive nella stessa transazione, e solo se la copia si registra davvero (non se
   * {@link adozioneSuperata}).
   */
  abstract registra(
    tenantId: string,
    dati: NuovaCopiaCartacea,
    traccia?: TracciaRegistrazione
  ): Promise<CopiaCartaceaRentri>
  /**
   * Prenota l'invio PRIMA di chiamare l'ente, in modo atomico per numero FIR: fra due richieste insieme (a mano, dal
   * job, da un altro processo) una sola ottiene `PRENOTATA`, le altre non devono inviare. Il margine riparte da adesso.
   */
  abstract prenotaInvio(
    tenantId: string,
    richiesta: RichiestaInvioCopia
  ): Promise<EsitoPrenotazioneInvio>
  /** L'ente ha rifiutato con certezza: la prenotazione, se e' ancora la nostra, torna com'era prima dell'invio. */
  abstract liberaInvio(tenantId: string, prenotazione: PrenotazioneInvio): Promise<void>
  abstract trova(tenantId: string, id: string): Promise<CopiaCartaceaRentri | null>
  /** Le copie dell'azienda, dalla piu' recente. */
  abstract elenca(tenantId: string, filtri?: FiltriCopieCartacee): Promise<CopiaCartaceaRentri[]>
}
