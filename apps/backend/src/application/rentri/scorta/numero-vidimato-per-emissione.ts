import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'

/** Da dove consumare il numero vidimato all'emissione: sede e, se configurato, blocco. */
export interface RichiestaNumeroVidimato {
  numIscrSito: string
  codiceBlocco?: string
  /**
   * `false` = consumo «se c'e'»: scorta vuota = nessun consumo e nessun errore (FIR cartaceo in
   * MANUALE: l'utente puo' ancora usare il portale). Assente o `true` = obbligatorio, scorta vuota
   * = `SCORTA_RENTRI_VUOTA` (AUTOMATICA/IBRIDA, e la continuita' di K6).
   */
  obbligatorio?: boolean
}

/** Il consumo blocca l'emissione se la scorta e' vuota (default: si). */
export function consumoObbligatorio(
  richiesta: Pick<RichiestaNumeroVidimato, 'obbligatorio'>
): boolean {
  return richiesta.obbligatorio !== false
}

/** Numero dell'ente consumato da un FIR e byte del suo QR (Base64), come in scorta. */
export interface NumeroEnteDelFir {
  numeroFir: string
  qrCodeBytes: string | null
}

/** Quanto serve del client Prisma (o di una transaction) per leggere la scorta. */
export interface ClienteScortaLettura {
  rentriNumeroVidimato: {
    findMany(args: {
      where: { tenantId: string; firId: { in: string[] }; stato: 'USATO' }
      select: { firId: true; numeroFir: true; qrCodeBytes: true }
    }): Promise<Array<{ firId: string | null; numeroFir: string; qrCodeBytes: string | null }>>
  }
}

/**
 * Numero dell'ente (stato USATO) di piu' FIR in una sola query, per il PDF: stesso dato di
 * `RentriScortaRepository.trovaConsumatoDaFir`, ma senza una lettura per FIR nelle serie.
 */
export async function leggiNumeriEnteDeiFir(
  client: ClienteScortaLettura,
  tenantId: string,
  firIds: readonly string[]
): Promise<Map<string, NumeroEnteDelFir>> {
  const mappa = new Map<string, NumeroEnteDelFir>()
  if (firIds.length === 0) return mappa
  const righe = await client.rentriNumeroVidimato.findMany({
    where: { tenantId, firId: { in: [...firIds] }, stato: 'USATO' },
    select: { firId: true, numeroFir: true, qrCodeBytes: true },
  })
  for (const r of righe) {
    if (r.firId) mappa.set(r.firId, { numeroFir: r.numeroFir, qrCodeBytes: r.qrCodeBytes })
  }
  return mappa
}

/**
 * Il FIR com'e' per la stampa: se l'ente ha dato un numero dalla scorta (cartaceo vidimato) e il
 * FIR non ne ha gia' uno legato/un QR proprio, il PDF porta numero e QR dell'ente. Senza numero
 * consumato il FIR esce identico (nessun QR di ripiego).
 */
export function conNumeroEnte<
  T extends { rentriNumeroFir?: string | null; rentriQrCodeBytes?: string | null },
>(fir: T, ente: NumeroEnteDelFir | undefined): T {
  if (!ente) return fir
  return {
    ...fir,
    rentriNumeroFir: fir.rentriNumeroFir || ente.numeroFir,
    rentriQrCodeBytes: fir.rentriQrCodeBytes || ente.qrCodeBytes,
  }
}

/**
 * Decide SE un FIR che si sta emettendo e' soggetto a RENTRI (e quindi deve portare un numero
 * vidimato dalla scorta) e DA DOVE prenderlo. Porta verso l'emissione: l'use case non conosce
 * moduli, modalita' di legame ne' unita' locali.
 *
 * `null` = FIR non soggetto a RENTRI: nessun consumo, emissione come prima.
 */
export abstract class SorgenteNumeroVidimato {
  abstract perEmissione(fir: FIR, tenantId: string): Promise<RichiestaNumeroVidimato | null>

  /** Le stesse condizioni senza un FIR (avvisi preventivi: form e cruscotto). */
  abstract perTenant(tenantId: string): Promise<RichiestaNumeroVidimato | null>
}
