import type { Prisma } from '@prisma/client'
import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { stessoNumeroFir } from '../../../domain/rentri/numero-fir'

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
  /**
   * Periodo di continuita' RENTRI aperto per l'azienda (K6): l'emissione lo scrive su `firs.continuita_periodo_id`
   * nella stessa transaction. Presente solo in continuita'; il consumo e' sempre obbligatorio.
   */
  continuitaPeriodoId?: string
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
 * Il FIR che ha consumato quel numero vidimato (confronto senza separatori, come `stessoNumeroFir`), o `null` se non
 * c'e' o, per un caso anomalo, ce n'e' piu' d'uno. Serve per i FIR cartacei, il cui numero sta solo nella scorta e non
 * in `rentriNumeroFir`. `numeroCompatto` e' maiuscolo e senza separatori.
 */
export async function trovaFirIdPerNumeroVidimato(
  client: Pick<Prisma.TransactionClient, '$queryRaw'>,
  tenantId: string,
  numeroCompatto: string
): Promise<string | null> {
  const righe = await client.$queryRaw<Array<{ firId: string }>>`
    SELECT DISTINCT "fir_id"::text AS "firId"
      FROM "rentri_numeri_vidimati"
     WHERE "tenant_id" = ${tenantId}::uuid
       AND "stato"::text = 'USATO'
       AND "fir_id" IS NOT NULL
       AND upper(regexp_replace("numero_fir", '[[:space:]/_-]', '', 'g')) = ${numeroCompatto}`
  return righe.length === 1 ? righe[0].firId : null
}

/** Codice con cui la sync segna il FIR quando l'ente ha attribuito un numero diverso da quello inviato. */
const CODICE_NUMERO_FIR_DIVERSO = 'RENTRI_NUMERO_FIR_DIVERSO'

/**
 * Il FIR com'e' per la stampa. Regola: il PDF porta numero + QR della vidimazione (scorta) quando il
 * FIR non ha un numero proprio, oppure ne ha uno uguale a quello consumato; vale anche per i FIR
 * digitali AUTOMATICA/IBRIDA, perche' il numero consumato e' quello che l'ente ricevera'. Numero e QR
 * vengono SEMPRE dalla stessa fonte: se il FIR ha un numero proprio diverso da quello consumato
 * (formulario del portale agganciato, acquisito, adottato) o e' in `RENTRI_NUMERO_FIR_DIVERSO`
 * (l'ente non ha attribuito il numero consumato), la scorta non va sul PDF e il FIR esce com'e',
 * senza QR di ripiego.
 */
export function conNumeroEnte<
  T extends {
    rentriNumeroFir?: string | null
    rentriQrCodeBytes?: string | null
    rentriLastSyncErrorCode?: string | null
  },
>(fir: T, ente: NumeroEnteDelFir | undefined): T {
  if (!ente) return fir
  if (fir.rentriLastSyncErrorCode === CODICE_NUMERO_FIR_DIVERSO) return fir
  const proprio = fir.rentriNumeroFir
  if (proprio && !stessoNumeroFir(proprio, ente.numeroFir)) return fir
  return {
    ...fir,
    rentriNumeroFir: proprio || ente.numeroFir,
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

  /** Continuita' RENTRI (K6): la decisione presa potrebbe essere vecchia, la prossima lettura va fresca. */
  continuitaCambiata(_tenantId: string): void {}
}
