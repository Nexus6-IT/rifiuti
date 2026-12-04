import { rifiutoPericoloso } from '../../domain/fir/rifiuto-pericoloso'
import type { PrismaService } from '../../infrastructure/persistence/prisma.service'

/**
 * Giorni dall'accettazione oltre i quali il FIR pericoloso non ancora trasmesso diventa un AVVISO (prima e'
 * informativo). FIR in viaggio, P12, decisione D7: la trasmissione e' MANUALE e il cruscotto lo ricorda.
 *
 * ATTENZIONE, TERMINE NON CONFERMATO: il termine entro cui trasmettere non e' nel contratto API ne' in `docs/` ne' nei
 * due piani; le fonti trovate sono secondarie e discordanti (date e termini cambiati piu' volte). Il valore e' quindi un
 * DEFAULT PRUDENTE, configurabile con `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`: va sostituito con quello del D.M. 59/2023
 * e dei decreti direttoriali dopo averli riletti sul testo ufficiale. Finche' non e' confermato la UI lo chiama
 * «termine indicativo» e nessun testo parla di sanzioni.
 */
export const GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT = 5

/** Giorni di avviso configurati (variabile d'ambiente), o il default prudente se assente o non valido. */
export function giorniAvvisoTrasmissionePericolosi(
  ambiente: Record<string, string | undefined> = process.env
): number {
  const testo = (ambiente.RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI ?? '').trim()
  if (!/^\d{1,3}$/.test(testo)) return GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT
  const letto = Number(testo)
  return letto <= 365 ? letto : GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT
}

const MS_GIORNO = 24 * 60 * 60 * 1000
const STATI_FINALI = ['Accettato', 'RespintoAccettatoParzialmente'] as const

export interface FirPericolosoDaTrasmettere {
  firId: string
  numeroFir: string
  /** Quando il formulario e' risultato accettato (primo xFIR finale archiviato, altrimenti ultimo aggiornamento). */
  accettatoIl: Date
  /** Giorni interi dall'accettazione. */
  giorniDaAccettazione: number
  /** Vero se sono passati piu' giorni di quelli indicati come termine indicativo. */
  oltreTermine: boolean
}

/**
 * I FIR pericolosi accettati dei quali l'azienda non ha ancora trasmesso i dati (nessuna trasmissione in vigore),
 * dal piu' vecchio. SOLO LETTURA locale: non chiama l'ente e non trasmette nulla (D7). Si escludono i FIR bloccati
 * all'invio (importati, in attesa di riconciliazione).
 *
 * Limite: la data di accettazione non e' un campo del FIR; si usa il primo xFIR archiviato con stato finale (e' stato
 * scaricato all'esito) e, se manca, `updatedAt` del FIR. Una stima per difetto del ritardo e' accettabile per un avviso.
 */
export async function trovaFirPericolosiDaTrasmettere(
  prisma: Pick<PrismaService, 'db'>,
  tenantId: string,
  adesso: Date,
  giorniTermine: number = giorniAvvisoTrasmissionePericolosi()
): Promise<FirPericolosoDaTrasmettere[]> {
  const fir = await prisma.db.fIR.findMany({
    where: {
      tenantId,
      rentriNumeroFir: { not: null },
      rentriStatoFormulario: { in: [...STATI_FINALI] },
      bloccatoInvio: false,
      trasmissioniPericolosi: { none: { stato: 'TRASMESSA' } },
      OR: [{ cerCode: { endsWith: '*' } }, { wasteHazardClasses: { not: null } }],
    },
    select: {
      id: true,
      rentriNumeroFir: true,
      cerCode: true,
      wasteHazardClasses: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'asc' },
    take: 500,
  })
  const pericolosi = fir.filter(f =>
    rifiutoPericoloso({ cerCode: f.cerCode, caratteristichePericolo: f.wasteHazardClasses })
  )
  if (pericolosi.length === 0) return []

  const accettazioni = await prisma.db.firXfirRentri.groupBy({
    by: ['firId'],
    where: {
      tenantId,
      firId: { in: pericolosi.map(f => f.id) },
      statoFormulario: { in: [...STATI_FINALI] },
    },
    _min: { scaricatoIl: true },
  })
  const primoFinale = new Map(accettazioni.map(a => [a.firId, a._min.scaricatoIl]))

  return pericolosi
    .map(f => {
      const accettatoIl = primoFinale.get(f.id) ?? f.updatedAt
      const giorni = Math.max(0, Math.floor((adesso.getTime() - accettatoIl.getTime()) / MS_GIORNO))
      return {
        firId: f.id,
        numeroFir: f.rentriNumeroFir as string,
        accettatoIl,
        giorniDaAccettazione: giorni,
        oltreTermine: giorni > giorniTermine,
      }
    })
    .sort((a, b) => a.accettatoIl.getTime() - b.accettatoIl.getTime())
}
