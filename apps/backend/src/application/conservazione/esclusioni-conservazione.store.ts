import { Injectable } from '@nestjs/common'
import { RedisService } from '../../auth/services/redis.service'

/**
 * I motivi per cui la preparazione lascia fuori documenti e che meritano un avviso agli ADMIN (C9). Sono chiavi di
 * `EsitoPreparazione.saltati` (C5): il job di preparazione li consegna qui, gli avvisi li leggono. `SHA_NON_CORRISPONDE`
 * e' il segnale di manomissione: la sorgente non corrisponde piu' all'impronta registrata.
 */
export const MOTIVI_ESCLUSIONE = [
  'METADATO_MANCANTE',
  'FIR_SENZA_XFIR',
  'CLASSE_NON_CONFIGURATA',
  'SHA_NON_CORRISPONDE',
] as const
export type MotivoEsclusione = (typeof MOTIVI_ESCLUSIONE)[number]
export type ConteggiEsclusioni = Partial<Record<MotivoEsclusione, number>>

/** Quanto vive il riepilogo dell'ultimo giro: se il job di preparazione si ferma, gli avvisi non lavorano su dati vecchi. */
export const TTL_CONTEGGI_SECONDI = 3 * 3600
/** Il «gia' avvisato a quota N» vive a lungo: serve solo a non ripetere l'avviso a conteggio invariato. */
export const TTL_AVVISATO_SECONDI = 35 * 86_400

/**
 * Conteggi delle esclusioni per azienda e motivo, nel Redis dell'applicazione (stesso schema della firma degli avvisi
 * delle copie RENTRI): niente tabella, niente ricalcolo delle sorgenti. Tutto con scadenza: un Redis svuotato costa al
 * piu' un avviso in piu'. Solo conteggi, mai dati dei documenti.
 */
@Injectable()
export class EsclusioniConservazioneStore {
  constructor(private readonly redis: RedisService) {}

  private chiaveConteggi(tenantId: string): string {
    return `conservazione:esclusioni:${tenantId}`
  }
  private chiaveAvvisato(tenantId: string, motivo: string): string {
    return `conservazione:esclusioni-avvisate:${tenantId}:${motivo}`
  }

  /** Salva i conteggi dell'ultimo giro (anche tutti a zero: servono a chiudere gli avvisi risolti). */
  async salva(tenantId: string, saltati: Readonly<Record<string, number>>): Promise<void> {
    const conteggi: ConteggiEsclusioni = {}
    for (const m of MOTIVI_ESCLUSIONE) {
      const n = saltati[m]
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) conteggi[m] = Math.floor(n)
    }
    await this.redis.set(
      this.chiaveConteggi(tenantId),
      JSON.stringify(conteggi),
      TTL_CONTEGGI_SECONDI
    )
  }

  /** `null` = nessun giro recente (scaduto o mai fatto): nessun avviso, nessuna chiusura. */
  async leggi(tenantId: string): Promise<ConteggiEsclusioni | null> {
    const grezzo = await this.redis.get(this.chiaveConteggi(tenantId))
    if (grezzo === null) return null
    try {
      const j: unknown = JSON.parse(grezzo)
      if (j === null || typeof j !== 'object' || Array.isArray(j)) return null
      const conteggi: ConteggiEsclusioni = {}
      for (const m of MOTIVI_ESCLUSIONE) {
        const n = (j as Record<string, unknown>)[m]
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) conteggi[m] = Math.floor(n)
      }
      return conteggi
    } catch {
      return null
    }
  }

  async leggiAvvisato(tenantId: string, motivo: MotivoEsclusione): Promise<number | null> {
    const v = await this.redis.get(this.chiaveAvvisato(tenantId, motivo))
    if (v === null) return null
    const n = Number(v)
    return Number.isInteger(n) && n >= 0 ? n : null
  }

  /** `null` cancella il marcatore (problema risolto). */
  async scriviAvvisato(
    tenantId: string,
    motivo: MotivoEsclusione,
    conteggio: number | null
  ): Promise<void> {
    if (conteggio === null) await this.redis.delete(this.chiaveAvvisato(tenantId, motivo))
    else
      await this.redis.set(
        this.chiaveAvvisato(tenantId, motivo),
        String(conteggio),
        TTL_AVVISATO_SECONDI
      )
  }
}
