import { ordinaPer } from './chiavi'
import { kmPercorso } from './ordina-tappe'
import { arrotondaKg } from './quantita'
import type {
  AvvisoGiro,
  AvvisoTappa,
  CalcoloDistanze,
  Giro,
  MezzoPianificabile,
  PropostaGiri,
  Punto,
  RitiroPianificabile,
} from './tipi'

/** Giro con i km esatti: l'arrotondamento si fa solo in uscita, sui singoli giri e sul totale. */
export interface GiroComposto {
  giro: Giro
  kmEsatti: number
  /** Almeno una tappa prenderebbe l'autista del giro alla conferma: libera, o MANUALE senza autista. */
  assegnaAutista: boolean
}

/** I FIR non si scrivono, e l'autista scelto a mano resta. */
export const prendeAutista = (r: RitiroPianificabile): boolean =>
  r.blocco === null || (r.blocco.motivo === 'MANUALE' && r.blocco.autistaId === null)

const unDecimale = (km: number): number => Math.round(km * 10) / 10

export const sommaKg = (ritiri: readonly RitiroPianificabile[]): number =>
  arrotondaKg(ritiri.reduce((somma, r) => somma + (r.kg ?? 0), 0))

function avvisiTappa(
  r: RitiroPianificabile,
  ordine: number,
  mezzo: MezzoPianificabile
): AvvisoTappa[] {
  const avvisi: AvvisoTappa[] = []
  if (r.fuoriGiornoZona) avvisi.push('FUORI_GIORNO_ZONA')
  if (r.kg === null) avvisi.push('QUANTITA_IGNOTA')
  if (
    r.zonaId !== null &&
    mezzo.zonePreferite.length > 0 &&
    !mezzo.zonePreferite.includes(r.zonaId)
  ) {
    avvisi.push('MEZZO_NON_PREFERITO_PER_ZONA')
  }
  const ordineFisso = r.blocco?.ordineGiro ?? null
  if (ordineFisso !== null && ordineFisso !== ordine) avvisi.push('ORDINE_BLOCCATO_SPOSTATO')
  if (r.blocco?.motivo === 'FIR' && (ordineFisso === null || r.blocco.autistaId === null))
    avvisi.push('FIR_SENZA_ORDINE_O_AUTISTA')
  return avvisi
}

/** Carico, km e avvisi di un giro con le tappe nell'ordine dato (che non cambia). */
export function componiGiro(
  mezzo: MezzoPianificabile,
  autistaId: string | null,
  ritiri: readonly RitiroPianificabile[],
  deposito: Punto | null,
  distanze: CalcoloDistanze
): GiroComposto {
  const caricoKg = sommaKg(ritiri)
  // Quello del giro e quelli già salvati, che la conferma non cambia.
  const autisti = new Set([autistaId ?? [], ritiri.flatMap(r => r.blocco?.autistaId ?? [])].flat())

  const avvisi: AvvisoGiro[] = []
  if (mezzo.portataKg === null) avvisi.push('PORTATA_SCONOSCIUTA')
  else if (caricoKg > mezzo.portataKg) avvisi.push('PORTATA_SUPERATA')
  if (deposito === null) avvisi.push('DEPOSITO_SENZA_COORDINATE')
  if (autisti.size > 1) avvisi.push('AUTISTI_DIVERSI_NEI_BLOCCATI')
  if (autistaId === null) avvisi.push('SENZA_AUTISTA')

  const kmEsatti = kmPercorso(
    ritiri.flatMap(r => r.punto ?? []),
    deposito,
    distanze
  )
  return {
    kmEsatti,
    assegnaAutista: ritiri.some(prendeAutista),
    giro: {
      automezzoId: mezzo.id,
      autistaId,
      trasportatoreId: mezzo.trasportatoreId,
      tappe: ritiri.map((r, i) => ({
        ritiroId: r.id,
        ordine: i + 1,
        bloccata: r.blocco !== null,
        avvisi: avvisiTappa(r, i + 1, mezzo),
      })),
      caricoKg,
      km: unDecimale(kmEsatti),
      avvisi,
    },
  }
}

/** I gruppi di giri che hanno lo stesso autista, nell'ordine dei giri. */
export function giriConStessoAutista(composti: readonly GiroComposto[]): GiroComposto[][] {
  const perAutista = new Map<string, GiroComposto[]>()
  for (const c of composti) {
    const { autistaId } = c.giro
    if (autistaId === null) continue
    perAutista.set(autistaId, [...(perAutista.get(autistaId) ?? []), c])
  }
  return [...perAutista.values()].filter(gruppo => gruppo.length > 1)
}

/** Il doppio autista è già tutto salvato: la conferma non lo creerebbe e qui non si può correggere. */
export const doppioGiaSalvato = (gruppo: readonly GiroComposto[]): boolean =>
  gruppo.every(c => !c.assegnaAutista)

export function componiProposta(
  composti: readonly GiroComposto[],
  nonAssegnati: PropostaGiri['nonAssegnati']
): PropostaGiri {
  const conAvviso = new Set(giriConStessoAutista(composti).filter(doppioGiaSalvato).flat())
  return {
    giri: composti.map(c =>
      conAvviso.has(c) ? { ...c.giro, avvisi: [...c.giro.avvisi, 'AUTISTA_IN_PIU_GIRI'] } : c.giro
    ),
    nonAssegnati: ordinaPer(nonAssegnati, n => [n.ritiroId]),
    kmTotali: unDecimale(composti.reduce((somma, c) => somma + c.kmEsatti, 0)),
  }
}
