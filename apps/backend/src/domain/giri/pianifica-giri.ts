import { minimoPer, ordinaPer } from './chiavi'
import {
  componiGiro,
  componiProposta,
  prendeAutista,
  sommaKg,
  type GiroComposto,
} from './componi-giro'
import { ordinaTappe } from './ordina-tappe'
import type {
  AutistaPianificabile,
  CalcoloDistanze,
  InputPianificazione,
  MezzoPianificabile,
  MotivoNonAssegnato,
  PropostaGiri,
  Punto,
  RitiroPianificabile,
} from './tipi'

type RitiroConPunto = RitiroPianificabile & { punto: Punto }

interface GiroAperto {
  mezzo: MezzoPianificabile
  autista: AutistaPianificabile | null
  ritiri: RitiroConPunto[]
}

type NonAssegnati = Map<string, MotivoNonAssegnato>

const haPunto = (r: RitiroPianificabile): r is RitiroConPunto => r.punto !== null
const bastaLaPortata = (m: MezzoPianificabile, kg: number): boolean =>
  m.portataKg === null || kg <= m.portataKg
const chiaveBloccato = (r: RitiroPianificabile): [number, string] => [
  r.blocco?.ordineGiro ?? Infinity,
  r.id,
]
/** Ordine in cui i ritiri liberi scelgono il giro: zona (senza zona in fondo), ADR, i più pesanti, id. */
const chiaveLibero = (r: RitiroPianificabile): Array<string | number> => [
  r.zonaId === null ? 1 : 0,
  r.zonaId ?? '',
  r.adr ? 0 : 1,
  -(r.kg ?? 0),
  r.id,
]

/** Pianificazione di un trasportatore: mezzi, autisti e ritiri non si mescolano mai fra trasportatori. */
class PianificazioneTrasportatore {
  private giri: GiroAperto[] = []
  readonly nonAssegnati: NonAssegnati = new Map()

  constructor(
    private readonly deposito: Punto | null,
    private readonly mezzi: MezzoPianificabile[],
    private readonly autisti: AutistaPianificabile[],
    private readonly distanze: CalcoloDistanze
  ) {}

  esegui(ritiri: readonly RitiroPianificabile[]): GiroComposto[] {
    const conPunto = ritiri.filter(haPunto)
    for (const r of ritiri) if (!haPunto(r)) this.nonAssegnati.set(r.id, 'COORDINATE_MANCANTI')

    this.apriGiriBloccati(conPunto.filter(r => r.blocco !== null))
    this.collocaLiberi(conPunto.filter(r => r.blocco === null))

    return ordinaPer(this.giri, g => [g.mezzo.targa, g.mezzo.id]).map(g =>
      componiGiro(
        g.mezzo,
        g.autista?.id ?? null,
        ordinaTappe(g.ritiri, this.deposito, this.distanze),
        this.deposito,
        this.distanze
      )
    )
  }

  // --- Bloccati -----------------------------------------------------------------------------------

  private apriGiriBloccati(bloccati: readonly RitiroConPunto[]): void {
    const perMezzo = new Map<MezzoPianificabile, RitiroConPunto[]>()
    for (const r of ordinaPer(bloccati, chiaveBloccato)) {
      // Un mezzo non più disponibile (o di un altro trasportatore) vale come mezzo mancante.
      const mezzo = this.mezzi.find(m => m.id === r.blocco?.automezzoId)
      if (!mezzo) this.nonAssegnati.set(r.id, 'BLOCCATO_SENZA_MEZZO')
      // L'ADR vale anche contro una scelta fatta a mano: il ritiro torna all'ufficio con il motivo.
      else if (r.adr && (!mezzo.adr || this.autistaScelto(r)?.adrValido === false))
        this.nonAssegnati.set(r.id, 'ADR')
      else perMezzo.set(mezzo, [...(perMezzo.get(mezzo) ?? []), r])
    }

    // Prima i giri con l'autista scelto a mano, poi gli altri: così un autista già deciso per un
    // mezzo non viene preso come «libero» da un altro.
    const senzaScelta: GiroAperto[] = []
    for (const [mezzo, suoi] of perMezzo) {
      // Decide il primo bloccato con una scelta: se quell'autista non è disponibile non si passa al
      // successivo, il giro resta senza.
      const conScelta = suoi.find(r => r.blocco?.autistaId)
      const autista = (conScelta && this.autistaScelto(conScelta)) ?? null
      const abilitati = suoi.filter(r => !r.adr || autista === null || autista.adrValido)
      for (const r of suoi) if (!abilitati.includes(r)) this.nonAssegnati.set(r.id, 'ADR')
      const giro = { mezzo, autista, ritiri: abilitati }
      this.giri.push(giro)
      if (!conScelta) senzaScelta.push(giro)
    }
    // Un MANUALE senza autista prenderebbe quello del giro: se guida già un altro giro si rinuncia a
    // lui, e l'ultimo giro che ne resta lo tiene. I valori già salvati non cambiano.
    for (const giro of this.giri) {
      const altrove = this.giri.some(g => g !== giro && g.autista === giro.autista)
      if (giro.autista === null || !altrove || !giro.ritiri.some(prendeAutista)) continue
      giro.autista = null
      senzaScelta.push(giro)
    }
    const serveAdr = (g: GiroAperto): boolean => g.ritiri.some(r => r.adr)
    for (const giro of ordinaPer(senzaScelta, g => [
      serveAdr(g) ? 0 : 1,
      g.mezzo.targa,
      g.mezzo.id,
    ])) {
      giro.autista = this.autistaLibero(serveAdr(giro)) ?? null
    }
  }

  private autistaScelto(r: RitiroPianificabile): AutistaPianificabile | undefined {
    return this.autisti.find(a => a.id === r.blocco?.autistaId)
  }

  // --- Liberi -------------------------------------------------------------------------------------

  private collocaLiberi(liberi: readonly RitiroConPunto[]): void {
    let daCollocare = ordinaPer(liberi, chiaveLibero)
    // La riduzione può liberare un mezzo che serve a un ritiro rimasto fuori: si riprova finché
    // ne entra almeno uno.
    for (;;) {
      const fuori = daCollocare.filter(r => !this.colloca(r))
      this.riduciMezzi()
      if (fuori.length === 0 || fuori.length === daCollocare.length) {
        for (const r of fuori) this.nonAssegnati.set(r.id, this.motivo(r))
        return
      }
      daCollocare = fuori
    }
  }

  private colloca(r: RitiroConPunto): boolean {
    return this.inserisci(r, this.giri) || this.apriGiro(r) || this.cambiaAutista(r)
  }

  /**
   * Ultima possibilità di un ritiro ADR: un mezzo ADR già aperto con un autista non abilitato, che
   * lascia il posto a uno abilitato libero. L'autista scelto a mano non si tocca.
   */
  private cambiaAutista(r: RitiroConPunto): boolean {
    const abilitato = r.adr ? this.autistaLibero(true) : undefined
    if (!abilitato) return false
    const giro = this.migliore(
      r,
      this.giri.filter(
        g =>
          g.mezzo.adr &&
          g.autista?.adrValido === false &&
          this.ciSta(r, g) &&
          g.ritiri.every(t => !t.blocco?.autistaId)
      )
    )
    if (!giro) return false
    giro.autista = abilitato
    giro.ritiri.push(r)
    return true
  }

  private inserisci(r: RitiroConPunto, giri: readonly GiroAperto[]): boolean {
    const scelto = this.migliore(
      r,
      giri.filter(
        g =>
          this.accettaLiberi(g) &&
          (!r.adr || (g.mezzo.adr && g.autista?.adrValido === true)) &&
          this.ciSta(r, g)
      )
    )
    scelto?.ritiri.push(r)
    return scelto !== undefined
  }

  /** Un autista bloccato su più giri non prende altri ritiri: con una tappa libera sarebbe un errore. */
  private accettaLiberi(g: GiroAperto): boolean {
    return g.autista !== null && this.giri.filter(x => x.autista === g.autista).length === 1
  }

  private ciSta(r: RitiroConPunto, g: GiroAperto): boolean {
    return bastaLaPortata(g.mezzo, sommaKg([...g.ritiri, r]))
  }

  /** Il giro migliore per il ritiro: prima la stessa zona, poi il più vicino. */
  private migliore(r: RitiroConPunto, giri: readonly GiroAperto[]): GiroAperto | undefined {
    return minimoPer(giri, g => [
      r.zonaId !== null && g.ritiri.some(t => t.zonaId === r.zonaId) ? 0 : 1,
      this.kmDalGiro(r, g),
      g.mezzo.targa,
      g.mezzo.id,
    ])
  }

  private kmDalGiro(r: RitiroConPunto, g: GiroAperto): number {
    const punti = g.ritiri.map(t => t.punto)
    if (this.deposito) punti.push(this.deposito)
    return Math.min(...punti.map(p => this.distanze.km(p, r.punto)))
  }

  private apriGiro(r: RitiroConPunto): boolean {
    const usati = new Set(this.giri.map(g => g.mezzo.id))
    const mezzo = minimoPer(
      this.mezzi.filter(m => !usati.has(m.id) && (!r.adr || m.adr) && bastaLaPortata(m, r.kg ?? 0)),
      m => [
        r.zonaId !== null && m.zonePreferite.includes(r.zonaId) ? 0 : 1,
        !r.adr && m.adr ? 1 : 0,
        m.portataKg !== null ? 0 : 1,
        -(m.portataKg ?? 0),
        m.targa,
        m.id,
      ]
    )
    const autista = this.autistaLibero(r.adr)
    if (!mezzo || !autista) return false
    this.giri.push({ mezzo, autista, ritiri: [r] })
    return true
  }

  private autistaLibero(serveAdr: boolean): AutistaPianificabile | undefined {
    const usati = new Set(this.giri.map(g => g.autista?.id))
    return minimoPer(
      this.autisti.filter(a => !usati.has(a.id) && (!serveAdr || a.adrValido)),
      a => [!serveAdr && a.adrValido ? 1 : 0, a.etichetta, a.id]
    )
  }

  /** Perché un ritiro libero non sta in nessun giro. */
  private motivo(r: RitiroConPunto): MotivoNonAssegnato {
    if (this.mezzi.length === 0 || this.autisti.length === 0) return 'NESSUN_MEZZO_O_AUTISTA'
    const capienti = this.mezzi.filter(m => bastaLaPortata(m, r.kg ?? 0))
    if (capienti.length === 0) return 'PORTATA'
    if (r.adr) {
      if (!this.mezzi.some(m => m.adr) || !this.autisti.some(a => a.adrValido)) return 'ADR'
      if (!capienti.some(m => m.adr)) return 'PORTATA'
      // Un ritiro uguale ma non ADR troverebbe posto: a tenerlo fuori è l'abilitazione.
      const usati = new Set(this.giri.map(g => g.mezzo.id))
      const postoSenzaAdr =
        this.giri.some(g => this.accettaLiberi(g) && this.ciSta(r, g)) ||
        (capienti.some(m => !usati.has(m.id)) && this.autistaLibero(false) !== undefined)
      if (postoSenzaAdr) return 'ADR'
    }
    return 'NESSUN_MEZZO_O_AUTISTA'
  }

  // --- Riduzione dei mezzi --------------------------------------------------------------------------

  /** Un mezzo in meno vale più di qualche km: scioglie ogni giro che entra per intero negli altri. */
  private riduciMezzi(): void {
    let cambiato = true
    while (cambiato) {
      cambiato = ordinaPer(
        this.giri.filter(g => g.ritiri.every(r => r.blocco === null)),
        g => [g.ritiri.length, g.mezzo.targa, g.mezzo.id]
      ).some(g => this.sciogli(g))
    }
  }

  private sciogli(giro: GiroAperto): boolean {
    // Prova su una copia: se anche una sola tappa non entra, non è successo niente.
    const altri = this.giri.filter(g => g !== giro).map(g => ({ ...g, ritiri: [...g.ritiri] }))
    if (!ordinaPer(giro.ritiri, chiaveLibero).every(r => this.inserisci(r, altri))) return false
    this.giri = altri
    return true
  }
}

/**
 * Propone i giri del giorno: prima meno mezzi, poi meno km, entro portata, ADR, zone e fasce.
 * Euristica deterministica: lo stesso input, in qualunque ordine, dà la stessa proposta. Ogni ritiro
 * è in un giro oppure fra i non assegnati con il motivo.
 */
export function pianificaGiri(input: InputPianificazione, distanze: CalcoloDistanze): PropostaGiri {
  const depositi = new Map(input.trasportatori.map(t => [t.id, t.deposito]))
  // Anche i trasportatori presenti solo sui ritiri: nessun ritiro deve sparire.
  const ids = new Set([...depositi.keys(), ...input.ritiri.map(r => r.trasportatoreId)])
  const composti: GiroComposto[] = []
  const nonAssegnati: PropostaGiri['nonAssegnati'] = []

  for (const id of ordinaPer([...ids], x => [x])) {
    const suoi = <T extends { id: string; trasportatoreId: string }>(elenco: readonly T[]): T[] =>
      ordinaPer(
        elenco.filter(x => x.trasportatoreId === id),
        x => [x.id]
      )
    const pianificazione = new PianificazioneTrasportatore(
      depositi.get(id) ?? null,
      suoi(input.mezzi),
      suoi(input.autisti),
      distanze
    )
    composti.push(...pianificazione.esegui(suoi(input.ritiri)))
    for (const [ritiroId, motivo] of pianificazione.nonAssegnati)
      nonAssegnati.push({ ritiroId, motivo })
  }
  return componiProposta(composti, nonAssegnati)
}
