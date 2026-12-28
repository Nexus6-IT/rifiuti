// Caricamento delle fatture ricevute (4.5p): un solo file `file` per richiesta, al massimo un
// caricamento alla volta per processo (uno zip si decomprime fino a 100 MB e il parse è sincrono).
// Il posto si prende PRIMA di multer: chi aspetta non ha ancora il file in memoria.
import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Request, Response } from 'express'
import { finalize, type Observable } from 'rxjs'
import type {
  ArchiviaFattureRicevuteService,
  EsitoArchiviazioneFile,
  OrigineArchiviazione,
} from '../../application/sdi/ricevute/archivia-fatture-ricevute.service'
import { eZip, nomePulito } from '../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import { DIMENSIONE_MASSIMA_XML } from '../../infrastructure/fatturapa/ricevute/leggi-fattura-pa'
import {
  LIMITI_ZIP,
  eFileMetadati,
  leggiZip,
} from '../../infrastructure/fatturapa/ricevute/leggi-zip'

const MESSAGGIO_ZIP_TROPPO_GRANDE = 'Lo zip supera 50 MB'
const MESSAGGIO_FILE_TROPPO_GRANDE = 'Il file supera 5 MB'
const MESSAGGIO_RICHIESTA = 'Richiesta non valida: serve il file "file".'
const SECONDI_PRIMA_DI_RITENTARE = 5

/** Un posto solo, con attesa breve e coda limitata: in ordine di arrivo. */
@Injectable()
export class SemaforoCaricamentoFatture {
  attesaMassimaMs = 10_000
  codaMassima = 20
  private occupato = false
  private readonly coda: (() => void)[] = []

  /** Quanti aspettano il posto. */
  get inAttesa(): number {
    return this.coda.length
  }

  /**
   * La funzione che libera il posto, oppure `null` se la coda è piena, l'attesa è scaduta o chi
   * aspettava ha abbandonato (`abbandono`).
   */
  acquisisci(abbandono?: AbortSignal): Promise<(() => void) | null> {
    if (abbandono?.aborted) return Promise.resolve(null)
    if (!this.occupato) {
      this.occupato = true
      return Promise.resolve(this.liberatore())
    }
    if (this.coda.length >= this.codaMassima) return Promise.resolve(null)
    return new Promise(resolve => {
      const concludi = (esito: (() => void) | null): void => {
        clearTimeout(scadenza)
        abbandono?.removeEventListener('abort', rinuncia)
        resolve(esito)
      }
      const turno = (): void => concludi(this.liberatore())
      const rinuncia = (): void => {
        this.coda.splice(this.coda.indexOf(turno), 1)
        concludi(null)
      }
      const scadenza = setTimeout(rinuncia, this.attesaMassimaMs)
      abbandono?.addEventListener('abort', rinuncia, { once: true })
      this.coda.push(turno)
    })
  }

  /** Libera una volta sola; il posto passa al primo in coda. */
  private liberatore(): () => void {
    let libero = false
    return () => {
      if (libero) return
      libero = true
      const prossimo = this.coda.shift()
      if (prossimo) prossimo()
      else this.occupato = false
    }
  }
}

/** Il limite di multer è 1 byte oltre i 50 MB; i 5 MB dei file singoli li controlla `caricaFile`. */
const Multer = FileInterceptor('file', {
  limits: { fileSize: LIMITI_ZIP.dimensione + 1, files: 1, fields: 0 },
}) as new () => NestInterceptor

const interrotto = (): BadRequestException => new BadRequestException('Caricamento interrotto')

@Injectable()
export class CaricamentoFattureInterceptor implements NestInterceptor {
  private readonly multer = new Multer()

  constructor(private readonly semaforo: SemaforoCaricamentoFatture) {}

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = ctx.switchToHttp()
    const req = http.getRequest<Request>()
    const res = http.getResponse<Response>()

    const libera = await this.prendiPosto(res)
    if (!libera) {
      res.setHeader('Retry-After', String(SECONDI_PRIMA_DI_RITENTARE))
      throw new ServiceUnavailableException({
        message: 'Un altro caricamento è in corso: riprova fra poco.',
        error: 'CARICAMENTO_OCCUPATO',
      })
    }
    let passato = false
    try {
      const gestore = await this.ricevi(ctx, req, res, next)
      passato = true
      // Da qui il posto si libera quando l'archiviazione finisce, anche se il client se ne va.
      return gestore.pipe(finalize(libera))
    } finally {
      if (!passato) libera()
    }
  }

  /**
   * Il posto del caricamento; chi chiude mentre aspetta esce subito dalla coda. Con un corpo grande
   * non ancora letto il socket è in pausa e la chiusura non si vede: lì vale `attesaMassimaMs`.
   */
  private async prendiPosto(res: Response): Promise<(() => void) | null> {
    if (res.destroyed) throw interrotto()
    const abbandono = new AbortController()
    const chiusa = (): void => abbandono.abort()
    res.once('close', chiusa)
    try {
      const libera = await this.semaforo.acquisisci(abbandono.signal)
      if (!libera && abbandono.signal.aborted) throw interrotto()
      return libera
    } finally {
      res.removeListener('close', chiusa)
    }
  }

  /** Multer, interrotto se il client chiude prima di aver mandato tutto il corpo. */
  private async ricevi(
    ctx: ExecutionContext,
    req: Request,
    res: Response,
    next: CallHandler
  ): Promise<Observable<unknown>> {
    if (res.destroyed) throw interrotto()
    let chiusa: () => void = () => undefined
    const abbandono = new Promise<never>((_, rifiuta) => {
      chiusa = () => {
        if (!req.complete) rifiuta(interrotto())
      }
      res.once('close', chiusa)
    })
    try {
      return await Promise.race([this.multer.intercept(ctx, next), abbandono])
    } catch (errore) {
      if (errore instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException(MESSAGGIO_ZIP_TROPPO_GRANDE)
      }
      if (errore instanceof HttpException && errore.getStatus() === HttpStatus.BAD_REQUEST) {
        throw new BadRequestException(MESSAGGIO_RICHIESTA)
      }
      throw errore
    } finally {
      res.removeListener('close', chiusa)
    }
  }
}

const logger = new Logger('CaricamentoFattureRicevute')

const rifiutato = (nomeFile: string, motivo: string): EsitoArchiviazioneFile => ({
  nomeFile,
  esito: 'RIFIUTATO',
  motivo: 'FILE_NON_VALIDO',
  motivi: [motivo],
  fatture: [],
})

/**
 * `ignorati`: file che non sono fatture (in uno zip, o i metadati da soli), senza un esito proprio.
 * `nomiIgnorati`: i loro nomi, tranne quelli dei metadati.
 */
export interface EsitoCaricamentoFatture {
  esiti: EsitoArchiviazioneFile[]
  ignorati: number
  nomiIgnorati: string[]
}

/** Un esito per file; per uno zip uno per voce, e un file che fallisce non ferma gli altri. */
export async function caricaFile(
  archivio: Pick<ArchiviaFattureRicevuteService, 'archivia'>,
  tenantId: string,
  file: { nomeFile: string; contenuto: Buffer },
  origine: OrigineArchiviazione
): Promise<EsitoCaricamentoFatture> {
  // Chi sceglie tutto il contenuto della cartella estratta manda anche i metadati, uno alla volta.
  if (eFileMetadati(file.nomeFile)) return { esiti: [], ignorati: 1, nomiIgnorati: [] }
  if (!/\.zip$/i.test(file.nomeFile)) {
    if (file.contenuto.length > DIMENSIONE_MASSIMA_XML) {
      throw new PayloadTooLargeException(MESSAGGIO_FILE_TROPPO_GRANDE)
    }
    return {
      esiti: [await archivio.archivia(tenantId, file, origine)],
      ignorati: 0,
      nomiIgnorati: [],
    }
  }

  if (file.contenuto.length > LIMITI_ZIP.dimensione) {
    throw new PayloadTooLargeException(MESSAGGIO_ZIP_TROPPO_GRANDE)
  }
  const nomeZip = nomePulito(file.nomeFile)
  const zipRifiutato = (motivo: string): EsitoCaricamentoFatture => ({
    esiti: [rifiutato(nomeZip, motivo)],
    ignorati: 0,
    nomiIgnorati: [],
  })
  if (!eZip(file.nomeFile, file.contenuto)) return zipRifiutato('zip non leggibile')
  const zip = await leggiZip(file.contenuto)
  if (!zip.ok) return zipRifiutato(zip.motivo)

  const esiti: EsitoArchiviazioneFile[] = []
  for (const voce of zip.voci) {
    const { nome, contenuto, motivo } = voce
    // La memoria di una voce si rende appena è servita.
    voce.contenuto = null
    if (!contenuto) {
      esiti.push(rifiutato(nome, motivo ?? 'file non leggibile'))
      continue
    }
    try {
      esiti.push(await archivio.archivia(tenantId, { nomeFile: nome, contenuto }, origine))
    } catch (errore) {
      // Niente messaggio dell'errore: potrebbe riportare dati della fattura.
      logger.error(
        `Voce di uno zip non archiviata (azienda ${tenantId}, ${(errore as Error)?.name})`
      )
      esiti.push({
        ...rifiutato(nome, 'archiviazione non riuscita, riprova'),
        motivo: null,
      })
    }
    // Il parse è sincrono: fra una voce e l'altra si lascia spazio alle altre richieste.
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  return { esiti, ignorati: zip.ignorati, nomiIgnorati: zip.nomiIgnorati }
}
