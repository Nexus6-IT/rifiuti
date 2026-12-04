/**
 * Sblocco dell'invio a RENTRI di un lotto importato (I9, piano import 4.6).
 *
 * Il lavoro e' tutto nel database: la funzione `sblocca_importati` (SECURITY DEFINER) controlla azienda
 * attiva, lotto, rapporto `CHIUSO` alla versione indicata, verbale firmato; classifica ogni riga
 * (identificativo noto -> `GIA_SU_RENTRI`; soggetto all'obbligo -> `DA_TRASMETTERE`; altrimenti
 * `NON_TRASMISSIBILE`; FIR importati sbloccati) e scrive la traccia `sblocchi_import`. Qui si fanno
 * le verifiche che danno all'operatore un messaggio chiaro (ruolo, conferma, versione letta) e si
 * traducono gli errori della funzione.
 *
 * Nessun invio parte da qui: i movimenti `DA_TRASMETTERE` restano in coda manuale e partono solo con
 * «Trasmetti ora», con `RENTRI_REGISTRO_INVII_ATTIVI` acceso, in ordine di protocollo. Nessun job.
 *
 * `anteprima` esegue la STESSA funzione e poi annulla la transazione: i conteggi che si mostrano al
 * primo passaggio sono quelli che lo sblocco produrra', senza una seconda copia della classificazione.
 *
 * Log: solo id tecnici e conteggi.
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantContext } from '../../../core/context/tenant-context'
import { LoggerService } from '../../../core/logger/logger.service'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { RapportoNonTrovatoError, VersioneCambiataError } from '../riconciliazione/errori'
import {
  LottoGiaSbloccatoError,
  LottoNonSbloccabileError,
  LottoNonTrovatoError,
  RapportoNonChiusoError,
  SbloccoNonConsentitoError,
  SbloccoSenzaConfermaError,
  VerbaleMancanteError,
} from './errori-sblocco'

/**
 * Giorno da cui i movimenti senza identificativo RENTRI sono soggetti all'obbligo di trasmissione del
 * registro (Q4: «fuori obbligo» = per data o per registro). Prima dell'inizio dell'obbligo RENTRI un
 * movimento resta `NON_TRASMISSIBILE`. Il valore va confermato con la normativa (D.M. 59/2023) prima del
 * primo sblocco reale; si puo' passare un altro giorno alla richiesta e finisce nella traccia.
 */
export const OBBLIGO_RENTRI_REGISTRO_DAL = '2025-02-13'

export interface RichiestaSblocco {
  readonly tenantId: string
  readonly lottoId: string
  /** Id della radice del rapporto (la prima versione). */
  readonly radiceId: string
  /** Versione del rapporto letta dall'operatore: se nel frattempo e' cambiata, 409. */
  readonly versione: number
  readonly utenteId: string
  readonly ruolo: string
  /** Giorno `YYYY-MM-DD`; assente = `OBBLIGO_RENTRI_REGISTRO_DAL`. */
  readonly obbligoDal?: string
}

export interface EsitoSblocco {
  readonly sbloccoId: string
  readonly giaSuRentri: number
  readonly daTrasmettere: number
  readonly nonTrasmissibili: number
  readonly firSbloccati: number
}

/** Sentinella per annullare la transazione dell'anteprima portando fuori il risultato. */
class AnnullaAnteprima extends Error {
  constructor(readonly esito: EsitoSblocco) {
    super('anteprima: transazione annullata')
  }
}

type Tx = Prisma.TransactionClient

const FORMATO_GIORNO = /^\d{4}-\d{2}-\d{2}$/

@Injectable()
export class SbloccaLottoUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('SbloccaLottoUseCase')
  }

  /** Cosa farebbe lo sblocco, senza cambiare nulla. */
  async anteprima(r: RichiestaSblocco): Promise<Omit<EsitoSblocco, 'sbloccoId'>> {
    this.controllaRuolo(r)
    const giorno = this.giornoObbligo(r)
    try {
      await this.nelTenant(r.tenantId, async tx => {
        const esito = await this.eseguiFunzione(tx, r, giorno)
        throw new AnnullaAnteprima(esito)
      })
    } catch (e) {
      if (e instanceof AnnullaAnteprima) {
        const { sbloccoId: _scartato, ...conteggi } = e.esito
        return conteggi
      }
      throw this.traduci(e)
    }
    throw new Error('anteprima: la transazione non doveva concludersi')
  }

  async sblocca(r: RichiestaSblocco & { readonly conferma: boolean }): Promise<EsitoSblocco> {
    this.controllaRuolo(r)
    if (r.conferma !== true) throw new SbloccoSenzaConfermaError()
    const giorno = this.giornoObbligo(r)
    try {
      const esito = await this.nelTenant(
        r.tenantId,
        async tx => await this.eseguiFunzione(tx, r, giorno)
      )
      this.logger.info('Invio dell import sbloccato', {
        tenantId: r.tenantId,
        lottoId: r.lottoId,
        sbloccoId: esito.sbloccoId,
        giaSuRentri: esito.giaSuRentri,
        daTrasmettere: esito.daTrasmettere,
        nonTrasmissibili: esito.nonTrasmissibili,
        firSbloccati: esito.firSbloccati,
      })
      return esito
    } catch (e) {
      throw this.traduci(e)
    }
  }

  // --- Interni -------------------------------------------------------------------------------

  private nelTenant<R>(tenantId: string, fn: (tx: Tx) => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, async () => await this.prisma.$transaction(fn))
  }

  private controllaRuolo(r: RichiestaSblocco): void {
    if (r.ruolo !== 'SUPER_ADMIN') throw new SbloccoNonConsentitoError()
  }

  private giornoObbligo(r: RichiestaSblocco): string {
    const giorno = r.obbligoDal ?? OBBLIGO_RENTRI_REGISTRO_DAL
    if (!FORMATO_GIORNO.test(giorno) || Number.isNaN(Date.parse(`${giorno}T00:00:00Z`)))
      throw new RangeError('la data dell obbligo deve essere un giorno YYYY-MM-DD')
    return giorno
  }

  /**
   * Verifica la versione letta (messaggio chiaro, 409) e chiama la funzione. Il lock sulla radice
   * non serve: la funzione blocca il lotto e rilegge il rapporto nella stessa transazione.
   */
  private async eseguiFunzione(tx: Tx, r: RichiestaSblocco, giorno: string): Promise<EsitoSblocco> {
    const ultima = await tx.rapportoRiconciliazione.findFirst({
      where: { tenantId: r.tenantId, radiceId: r.radiceId },
      orderBy: { versione: 'desc' },
      select: { versione: true, stato: true, lottiImportIds: true },
    })
    if (!ultima) throw new RapportoNonTrovatoError()
    if (ultima.versione !== r.versione) throw new VersioneCambiataError(r.versione, ultima.versione)
    if (ultima.stato !== 'CHIUSO') throw new RapportoNonChiusoError('non e chiuso')
    const righe = await tx.$queryRaw<Array<{ esito: EsitoSblocco }>>`
      SELECT sblocca_importati(
        ${r.tenantId}::uuid, ${r.lottoId}::uuid, ${r.radiceId}::uuid, ${r.versione}::int,
        ${r.utenteId}::uuid, ${giorno}::date
      ) AS esito`
    return righe[0].esito
  }

  /** Errori della funzione (SQLSTATE `WS00x`) in errori di dominio; il resto passa invariato. */
  private traduci(e: unknown): unknown {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return e
    const meta = (e.meta ?? {}) as { code?: string; message?: string }
    const testo = `${meta.message ?? ''} ${e.message}`
    switch (meta.code) {
      case 'WS001':
        return new LottoNonTrovatoError()
      case 'WS002':
        return new LottoNonSbloccabileError(
          /COMPLETATO/.test(testo)
            ? 'il lotto non e concluso (COMPLETATO)'
            : 'non ha movimenti ne FIR'
        )
      case 'WS003':
        return new RapportoNonChiusoError(
          /non comprende/.test(testo)
            ? 'non comprende il lotto'
            : 'non e chiuso alla versione indicata'
        )
      case 'WS004':
        return new VerbaleMancanteError()
      case 'WS005':
        return new LottoGiaSbloccatoError()
      default:
        return e
    }
  }
}
