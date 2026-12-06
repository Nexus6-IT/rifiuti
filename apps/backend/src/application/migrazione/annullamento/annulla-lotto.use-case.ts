/**
 * Annullamento di un lotto di import (I10, piano import 4.6, Q6).
 *
 * Il lavoro e' tutto nel database: la funzione `annulla_lotto_import` (SECURITY DEFINER) controlla azienda
 * attiva, stato del lotto (`COMPLETATO` o `FALLITO`), nessuna riga sbloccata e che NULLA dipenda dal lotto
 * (correzioni, legami, abbinamenti, ricopie, FIR collegati da altri lotti, chiavi esterne da record non
 * importati); poi cancella in ordine di dipendenza, porta il lotto `ANNULLATO` e scrive la traccia
 * `annullamenti_lotto_import`. Qui si fanno le verifiche che danno all'operatore un messaggio chiaro (ruolo,
 * conferma, motivo), si scrive l'audit applicativo (`activity_logs`, nella STESSA transazione) e si traducono
 * gli errori della funzione.
 *
 * `anteprima` esegue la STESSA funzione e poi annulla la transazione: i conteggi che si mostrano al primo
 * passaggio sono quelli che l'annullamento cancellera', e le dipendenze sono quelle vere. Il ruolo applicativo
 * non ha il permesso di cancellare le righe importate se non attraverso la funzione.
 *
 * Dopo l'annullamento il lotto resta `ANNULLATO` e le chiavi legacy tornano libere: un nuovo lotto le inserisce
 * di nuovo. Log: solo id tecnici e conteggi.
 */
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantContext } from '../../../core/context/tenant-context'
import { LoggerService } from '../../../core/logger/logger.service'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { LottoNonTrovatoError } from '../sblocco/errori-sblocco'
import {
  AnnullamentoNonConsentitoError,
  AnnullamentoSenzaConfermaError,
  LottoConDipendenzeError,
  LottoNonAnnullabileError,
  LottoSbloccatoError,
  MotivoAnnullamentoMancanteError,
} from './errori-annullamento'

export interface RichiestaAnnullamento {
  readonly tenantId: string
  readonly lottoId: string
  readonly utenteId: string
  readonly ruolo: string
  readonly motivo: string
}

/** Righe cancellate (o da cancellare, nell'anteprima) per tabella. */
export type ConteggiCancellati = Readonly<Record<string, number>>

export interface EsitoAnnullamento {
  readonly annullamentoId: string
  readonly cancellate: ConteggiCancellati
}

export interface AnteprimaAnnullamento {
  readonly cancellate: ConteggiCancellati
}

/** Un lotto FALLITO dell'azienda: righe parziali da annullare (non entra in nessun rapporto). */
export interface LottoFallito {
  readonly id: string
  readonly ambito:
    | 'ANAGRAFICHE'
    | 'REGISTRO'
    | 'GIACENZE'
    | 'FIR'
    | 'ADDEBITI'
    | 'CONTRATTI'
    | 'ARCHIVIO'
  readonly archivio: string
  readonly stato: 'FALLITO'
  readonly errore: string | null
  readonly avviatoIl: string
}

/** Sentinella per annullare la transazione dell'anteprima portando fuori il risultato. */
class AnnullaAnteprima extends Error {
  constructor(readonly esito: EsitoAnnullamento) {
    super('anteprima: transazione annullata')
  }
}

type Tx = Prisma.TransactionClient

const MOTIVO_MIN = 10
const MOTIVO_MAX = 500

@Injectable()
export class AnnullaLottoUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('AnnullaLottoUseCase')
  }

  /** Cosa cancellerebbe l'annullamento (o perche' non si puo'), senza cambiare nulla. */
  async anteprima(r: RichiestaAnnullamento): Promise<AnteprimaAnnullamento> {
    this.controllaRuolo(r)
    const motivo = this.motivoValido(r.motivo)
    try {
      await this.nelTenant(r.tenantId, async tx => {
        const esito = await this.eseguiFunzione(tx, { ...r, motivo })
        throw new AnnullaAnteprima(esito)
      })
    } catch (e) {
      if (e instanceof AnnullaAnteprima) return { cancellate: e.esito.cancellate }
      throw this.traduci(e)
    }
    throw new Error('anteprima: la transazione non doveva concludersi')
  }

  /** I lotti `FALLITO` dell'azienda: i rapporti non li contengono, quindi la pagina li elenca a parte. */
  async elencaFalliti(tenantId: string, ruolo: string): Promise<LottoFallito[]> {
    if (ruolo !== 'SUPER_ADMIN') throw new AnnullamentoNonConsentitoError()
    const lotti = await this.nelTenant(
      tenantId,
      async tx =>
        await tx.lottoImport.findMany({
          where: { tenantId, stato: 'FALLITO' },
          orderBy: { avviatoIl: 'desc' },
          select: { id: true, ambito: true, archivio: true, errore: true, avviatoIl: true },
        })
    )
    return lotti.map(l => ({
      id: l.id,
      ambito: l.ambito,
      archivio: l.archivio,
      stato: 'FALLITO' as const,
      errore: l.errore,
      avviatoIl: l.avviatoIl.toISOString(),
    }))
  }

  async annulla(
    r: RichiestaAnnullamento & { readonly conferma: boolean }
  ): Promise<EsitoAnnullamento> {
    this.controllaRuolo(r)
    const motivo = this.motivoValido(r.motivo)
    if (r.conferma !== true) throw new AnnullamentoSenzaConfermaError()
    try {
      const esito = await this.nelTenant(r.tenantId, async tx => {
        const fatto = await this.eseguiFunzione(tx, { ...r, motivo })
        // Audit applicativo nella stessa transazione: se non si scrive, l'annullamento torna indietro.
        await tx.activityLog.create({
          data: {
            tenantId: r.tenantId,
            userId: r.utenteId,
            action: 'IMPORT_LOTTO_ANNULLATO',
            description: 'Lotto di import annullato (righe importate cancellate, lotto ANNULLATO)',
            metadata: {
              lottoId: r.lottoId,
              annullamentoId: fatto.annullamentoId,
              cancellate: fatto.cancellate,
            },
          },
        })
        return fatto
      })
      this.logger.info('Lotto di import annullato', {
        tenantId: r.tenantId,
        lottoId: r.lottoId,
        annullamentoId: esito.annullamentoId,
        righe: Object.values(esito.cancellate).reduce((a, b) => a + b, 0),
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

  private controllaRuolo(r: RichiestaAnnullamento): void {
    if (r.ruolo !== 'SUPER_ADMIN') throw new AnnullamentoNonConsentitoError()
  }

  private motivoValido(motivo: string | undefined | null): string {
    const m = (motivo ?? '').trim()
    if (m.length < MOTIVO_MIN || m.length > MOTIVO_MAX) throw new MotivoAnnullamentoMancanteError()
    return m
  }

  private async eseguiFunzione(tx: Tx, r: RichiestaAnnullamento): Promise<EsitoAnnullamento> {
    const righe = await tx.$queryRaw<Array<{ esito: EsitoAnnullamento }>>`
      SELECT annulla_lotto_import(
        ${r.tenantId}::uuid, ${r.lottoId}::uuid, ${r.utenteId}::uuid, ${r.motivo}::text
      ) AS esito`
    return righe[0].esito
  }

  /** Errori della funzione (SQLSTATE `WS01x`) in errori di dominio; il resto passa invariato. */
  private traduci(e: unknown): unknown {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return e
    const meta = (e.meta ?? {}) as { code?: string; message?: string }
    const testo = `${meta.message ?? ''} ${e.message}`
    switch (meta.code) {
      case 'WS010':
        return new LottoNonTrovatoError()
      case 'WS011':
        return new LottoNonAnnullabileError('il lotto non e concluso (COMPLETATO o FALLITO)')
      case 'WS012':
        return new LottoNonAnnullabileError('il lotto e gia annullato', true)
      case 'WS013':
        return new LottoSbloccatoError()
      case 'WS014':
        return new LottoConDipendenzeError(this.leggiDipendenze(testo))
      case 'WS015':
        return new MotivoAnnullamentoMancanteError()
      case 'WS016':
        return new LottoNonAnnullabileError(
          "l'annullamento di questo ambito non e ancora disponibile"
        )
      default:
        return e
    }
  }

  private leggiDipendenze(testo: string): Record<string, number> {
    const trovato = /\{[^{}]*\}/.exec(testo)
    if (!trovato) return {}
    try {
      const grezzo = JSON.parse(trovato[0]) as Record<string, unknown>
      const out: Record<string, number> = {}
      for (const [k, v] of Object.entries(grezzo)) out[k] = Number(v)
      return out
    } catch {
      return {}
    }
  }
}
