import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Observable } from 'rxjs'
import { DIMENSIONE_MASSIMA_COPIA_CARTACEA } from '../../application/rentri/copia-cartacea-condizioni'

export const MESSAGGIO_DIMENSIONE_COPIA_CARTACEA = 'Il file supera i 5 MB ammessi dall’ente.'

/** Limiti del multipart: un solo file `copia` e il solo campo `dati`. Il controllo preciso (> 5 MB) lo fa il use case. */
const interno = FileInterceptor('copia', {
  limits: {
    fileSize: DIMENSIONE_MASSIMA_COPIA_CARTACEA + 1,
    files: 1,
    fields: 1,
    fieldSize: 64 * 1024,
  },
})

/**
 * Multipart della copia cartacea. Gli errori di multer diventano messaggi italiani senza dettagli interni; il file
 * resta in memoria (max 5 MB) e non viene mai scritto su disco.
 */
@Injectable()
export class CopiaCartaceaInterceptor implements NestInterceptor {
  private readonly multer = new (interno as new () => NestInterceptor)()

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(ctx, next)
    } catch (err) {
      if (err instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException(MESSAGGIO_DIMENSIONE_COPIA_CARTACEA)
      }
      if (err instanceof HttpException && err.getStatus() === 400) {
        throw new BadRequestException(
          'Richiesta non valida: servono il campo "dati" e un solo file "copia".'
        )
      }
      throw err
    }
  }
}
