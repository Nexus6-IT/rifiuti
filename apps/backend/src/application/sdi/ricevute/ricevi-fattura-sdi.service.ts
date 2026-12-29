// Fattura passiva arrivata dal provider (4.5p): scarico del file e archiviazione. La chiama
// l'elaborazione dell'inbox (`ElaboraEventiSdiService`), un file alla volta. Nessuna transazione ne'
// lock aperti durante lo scarico e la lettura (li apre l'archivio solo per scrivere).
//
// Non segnala gli scarti: lo fa chi chiude l'evento, e solo se l'ha chiuso davvero.
//
// Gli errori che escono di qui finiscono nei log: portano solo la fase e il nome o il codice
// dell'errore originale, mai il suo messaggio, che puo' citare dati della fattura.
import { Injectable } from '@nestjs/common'
import type { CodiceProviderSdi } from '../../../domain/fatturazione/sdi/codici'
import {
  FatturaRicevutaNonScaricabileError,
  TIMEOUT_SCARICO_FATTURA_MS,
  type FileFatturaRicevutaProvider,
  type ProviderSdi,
} from '../../fatturazione/sdi/provider-sdi.port'
import {
  ProviderSdiNonDisponibileError,
  RegistroProviderSdi,
} from '../../fatturazione/sdi/registro-provider-sdi'
import { ConfigurazioneSdiService } from '../configurazione-sdi.service'
import type { FatturaRicevutaSalvata } from '../evento-sdi'
import {
  ArchiviaFattureRicevuteService,
  type MotivoRifiuto,
} from './archivia-fatture-ricevute.service'

type MotivoScarto =
  | MotivoRifiuto
  | 'PROVIDER_NON_DISPONIBILE'
  | 'FATTURA_NON_DISPONIBILE'
  | 'AMBIENTE_DIVERSO'
  | 'ERRORE_ARCHIVIAZIONE'

/** Esito per `esito_elaborazione` di `eventi_sdi_ricevuti`. */
export type EsitoEventoFatturaRicevuta = 'ARCHIVIATA' | 'GIA_PRESENTE' | `SCARTATA:${MotivoScarto}`

/** Lo scarico dal provider e' fallito o scaduto: distingue attesa e motivo dello scarto finale. */
export class ErroreScaricoFattura extends Error {
  constructor(
    messaggio: string,
    /** Il provider ha risposto che la fattura non c'e'. */
    readonly permanente: boolean
  ) {
    super(messaggio)
  }
}

@Injectable()
export class RiceviFatturaSdiService {
  /** Sostituibile nei test. */
  timeoutScaricoMs = TIMEOUT_SCARICO_FATTURA_MS

  constructor(
    private readonly configurazione: ConfigurazioneSdiService,
    private readonly registro: RegistroProviderSdi,
    private readonly archivio: ArchiviaFattureRicevuteService
  ) {}

  /** Scarica e archivia; lancia sui guasti (l'evento resta da elaborare, lo scarto lo decide chi chiama). */
  async elabora(
    tenantId: string,
    provider: CodiceProviderSdi,
    f: FatturaRicevutaSalvata
  ): Promise<EsitoEventoFatturaRicevuta> {
    const config = await this.configurazione.leggiPerInvio(tenantId)
    // Provider cambiato dopo l'arrivo: le credenziali di ora sono di un altro.
    if (!config || config.provider !== provider) return 'SCARTATA:PROVIDER_NON_DISPONIBILE'
    // Lo stesso id nell'altro ambiente e' un'altra fattura, o nessuna. Gli eventi salvati senza
    // ambiente si elaborano con la configurazione di ora.
    if (f.ambiente !== null && f.ambiente !== config.ambiente) return 'SCARTATA:AMBIENTE_DIVERSO'
    let adattatore: ProviderSdi
    try {
      adattatore = this.registro.trova(provider)
    } catch (errore) {
      if (errore instanceof ProviderSdiNonDisponibileError) {
        return 'SCARTATA:PROVIDER_NON_DISPONIBILE'
      }
      throw errore
    }

    let file: FileFatturaRicevutaProvider
    try {
      file = await entro(
        adattatore.scaricaFatturaRicevuta(config.contesto, f.idProvider),
        this.timeoutScaricoMs
      )
    } catch (errore) {
      throw new ErroreScaricoFattura(
        messaggioSenzaDati('scarico', errore),
        errore instanceof FatturaRicevutaNonScaricabileError
      )
    }
    const r = await senzaDati('archiviazione', () =>
      this.archivio.archivia(tenantId, file, {
        tipo: 'PROVIDER',
        provider,
        ambiente: config.ambiente,
        idProvider: f.idProvider,
      })
    )
    if (r.esito === 'ARCHIVIATO') return 'ARCHIVIATA'
    if (r.esito === 'GIA_PRESENTE') return 'GIA_PRESENTE'
    return `SCARTATA:${r.motivo ?? 'FILE_NON_VALIDO'}`
  }
}

function messaggioSenzaDati(fase: string, errore: unknown): string {
  const { code, name } = (errore ?? {}) as { code?: unknown; name?: unknown }
  const tipo = typeof code === 'string' ? code : typeof name === 'string' ? name : 'errore'
  return `fattura ricevuta: ${fase} non riuscito (${tipo})`
}

async function senzaDati<R>(fase: string, fn: () => Promise<R>): Promise<R> {
  try {
    return await fn()
  } catch (errore) {
    throw new Error(messaggioSenzaDati(fase, errore))
  }
}

/** Il risultato di `p`, o un errore dopo `ms`; il timer si ripulisce sempre. */
async function entro<R>(p: Promise<R>, ms: number): Promise<R> {
  let timer: NodeJS.Timeout | undefined
  const scadenza = new Promise<never>((_risolvi, rifiuta) => {
    timer = setTimeout(
      () => rifiuta(Object.assign(new Error('tempo scaduto'), { name: 'TempoScaduto' })),
      ms
    )
  })
  try {
    return await Promise.race([p, scadenza])
  } finally {
    clearTimeout(timer)
  }
}
