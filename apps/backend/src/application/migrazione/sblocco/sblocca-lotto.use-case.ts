/**
 * Sblocco dell'invio a RENTRI di un lotto importato (I9, piano import 4.6).
 *
 * Il lavoro e' tutto nel database: la funzione `sblocca_importati` (SECURITY DEFINER) controlla azienda
 * attiva, lotto, rapporto `CHIUSO` alla versione indicata, verbale firmato; classifica ogni riga
 * (identificativo noto -> `GIA_SU_RENTRI`; data dall'inizio dell'obbligo dell'azienda -> `DA_TRASMETTERE`,
 * nata esclusa dal giro periodico; altrimenti `NON_TRASMISSIBILE`; FIR importati sbloccati) e scrive la traccia `sblocchi_import`. Qui si fanno
 * le verifiche che danno all'operatore un messaggio chiaro (ruolo, conferma, versione letta) e si
 * traducono gli errori della funzione.
 *
 * Nessun invio parte da qui: i movimenti `DA_TRASMETTERE` nascono ESCLUSI dall'invio automatico (il
 * giro periodico non li prende) e li rilascia solo «Trasmetti ora», con `RENTRI_REGISTRO_INVII_ATTIVI`
 * acceso, in ordine di protocollo. L'inizio dell'obbligo e' un dato dell'azienda, senza default.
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
  DataObbligoMancanteError,
  LottoGiaSbloccatoError,
  LottoNonSbloccabileError,
  LottoNonTrovatoError,
  RapportoNonChiusoError,
  VerbaleDecadutoError,
  RegistroNonCollegatoError,
  SbloccoNonConsentitoError,
  SbloccoSenzaConfermaError,
  VerbaleMancanteError,
} from './errori-sblocco'

export interface RichiestaSblocco {
  readonly tenantId: string
  readonly lottoId: string
  /** Id della radice del rapporto (la prima versione). */
  readonly radiceId: string
  /** Versione del rapporto letta dall'operatore: se nel frattempo e' cambiata, 409. */
  readonly versione: number
  readonly utenteId: string
  readonly ruolo: string
}

export interface EsitoSblocco {
  readonly sbloccoId: string
  readonly giaSuRentri: number
  readonly daTrasmettere: number
  readonly nonTrasmissibili: number
  readonly firSbloccati: number
  /** Inizio dell'obbligo dell'azienda usato per la classificazione (`YYYY-MM-DD`). */
  readonly obbligoDal: string
}

/** Sentinella per annullare la transazione dell'anteprima portando fuori il risultato. */
class AnnullaAnteprima extends Error {
  constructor(readonly esito: EsitoSblocco) {
    super('anteprima: transazione annullata')
  }
}

type Tx = Prisma.TransactionClient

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
    try {
      await this.nelTenant(r.tenantId, async tx => {
        const esito = await this.eseguiFunzione(tx, r)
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
    try {
      const esito = await this.nelTenant(r.tenantId, async tx => await this.eseguiFunzione(tx, r))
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

  /**
   * Verifica la versione letta (messaggio chiaro, 409) e chiama la funzione. Il lock sulla radice
   * non serve: la funzione blocca il lotto e rilegge il rapporto nella stessa transazione.
   */
  private async eseguiFunzione(tx: Tx, r: RichiestaSblocco): Promise<EsitoSblocco> {
    const ultima = await tx.rapportoRiconciliazione.findFirst({
      where: { tenantId: r.tenantId, radiceId: r.radiceId },
      orderBy: { versione: 'desc' },
      select: { versione: true, stato: true, lottiImportIds: true },
    })
    if (!ultima) throw new RapportoNonTrovatoError()
    if (ultima.versione !== r.versione) throw new VersioneCambiataError(r.versione, ultima.versione)
    if (ultima.stato !== 'CHIUSO') throw new RapportoNonChiusoError('non e chiuso')
    // D7: se un lotto del rapporto e stato annullato il verbale decade, anche per i lotti fratelli.
    // Si bloccano prima i lotti del rapporto (ordine per id): un annullamento concorrente, che tiene
    // il lock sul suo lotto, o finisce prima del conteggio o aspetta questa transazione. Il lock e FOR
    // UPDATE e non FOR SHARE: due sblocchi dello stesso lotto con FOR SHARE andrebbero in deadlock sul
    // successivo FOR UPDATE di `sblocca_importati`. Nessun ciclo con `annulla_lotto_import`, che prende
    // solo il proprio lotto (FOR UPDATE) e poi le righe figlie, mai altri lotti.
    await tx.$queryRaw`
      SELECT id FROM lotti_import
      WHERE tenant_id = ${r.tenantId}::uuid AND id = ANY(${[...ultima.lottiImportIds]}::uuid[])
      ORDER BY id FOR UPDATE`
    const annullati = await tx.lottoImport.count({
      where: { tenantId: r.tenantId, id: { in: [...ultima.lottiImportIds] }, stato: 'ANNULLATO' },
    })
    if (annullati > 0) throw new VerbaleDecadutoError()
    const righe = await tx.$queryRaw<Array<{ esito: EsitoSblocco }>>`
      SELECT sblocca_importati(
        ${r.tenantId}::uuid, ${r.lottoId}::uuid, ${r.radiceId}::uuid, ${r.versione}::int,
        ${r.utenteId}::uuid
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
      case 'WS006':
        return new DataObbligoMancanteError()
      case 'WS007':
        return new RegistroNonCollegatoError(Number(/(\d+) movimenti/.exec(testo)?.[1] ?? 0))
      default:
        return e
    }
  }
}
