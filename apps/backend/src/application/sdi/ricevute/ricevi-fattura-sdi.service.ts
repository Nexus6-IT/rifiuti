// Fattura passiva arrivata dal provider (4.5p): scarico del file e archiviazione. La chiama
// l'elaborazione dell'inbox (`ElaboraEventiSdiService`), un file alla volta. Nessuna transazione ne'
// lock aperti durante lo scarico e la lettura (li apre l'archivio solo per scrivere).
//
// Gli errori che escono di qui finiscono nei log: portano solo la fase e il nome o il codice
// dell'errore originale, mai il suo messaggio, che puo' citare dati della fattura.
import { Injectable } from '@nestjs/common'
import type { CodiceProviderSdi } from '../../../domain/fatturazione/sdi/codici'
import type { FatturaRicevutaGrezza, ProviderSdi } from '../../fatturazione/sdi/provider-sdi.port'
import {
  ProviderSdiNonDisponibileError,
  RegistroProviderSdi,
} from '../../fatturazione/sdi/registro-provider-sdi'
import { ConfigurazioneSdiService } from '../configurazione-sdi.service'
import {
  ArchiviaFattureRicevuteService,
  type MotivoRifiuto,
} from './archivia-fatture-ricevute.service'
import { segnalaScartoFatturaRicevuta } from './segnala-scarto-fattura-ricevuta'

type MotivoScarto = MotivoRifiuto | 'PROVIDER_NON_DISPONIBILE'

/** Esito per `esito_elaborazione` di `eventi_sdi_ricevuti`. */
export type EsitoEventoFatturaRicevuta = 'ARCHIVIATA' | 'GIA_PRESENTE' | `SCARTATA:${MotivoScarto}`

@Injectable()
export class RiceviFatturaSdiService {
  constructor(
    private readonly configurazione: ConfigurazioneSdiService,
    private readonly registro: RegistroProviderSdi,
    private readonly archivio: ArchiviaFattureRicevuteService
  ) {}

  /** Scarica e archivia; lancia sugli errori transitori (l'evento resta da elaborare). */
  async elabora(
    tenantId: string,
    provider: CodiceProviderSdi,
    f: FatturaRicevutaGrezza
  ): Promise<EsitoEventoFatturaRicevuta> {
    const scarta = (motivo: MotivoScarto): EsitoEventoFatturaRicevuta => {
      segnalaScartoFatturaRicevuta(tenantId, motivo)
      return `SCARTATA:${motivo}`
    }

    const config = await this.configurazione.leggiPerInvio(tenantId)
    // Provider cambiato dopo l'arrivo: le credenziali di ora sono di un altro.
    if (!config || config.provider !== provider) return scarta('PROVIDER_NON_DISPONIBILE')
    let adattatore: ProviderSdi
    try {
      adattatore = this.registro.trova(provider)
    } catch (errore) {
      if (errore instanceof ProviderSdiNonDisponibileError) {
        return scarta('PROVIDER_NON_DISPONIBILE')
      }
      throw errore
    }

    const file = await senzaDati('scarico', () =>
      adattatore.scaricaFatturaRicevuta(config.contesto, f.idProvider)
    )
    const r = await senzaDati('archiviazione', () =>
      this.archivio.archivia(tenantId, file, {
        tipo: 'PROVIDER',
        provider,
        idProvider: f.idProvider,
      })
    )
    if (r.esito === 'ARCHIVIATO') return 'ARCHIVIATA'
    if (r.esito === 'GIA_PRESENTE') return 'GIA_PRESENTE'
    return scarta(r.motivo ?? 'FILE_NON_VALIDO')
  }
}

async function senzaDati<R>(fase: string, fn: () => Promise<R>): Promise<R> {
  try {
    return await fn()
  } catch (errore) {
    const { code, name } = (errore ?? {}) as { code?: unknown; name?: unknown }
    const tipo = typeof code === 'string' ? code : typeof name === 'string' ? name : 'errore'
    throw new Error(`fattura ricevuta: ${fase} non riuscito (${tipo})`)
  }
}
