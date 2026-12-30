import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { Response } from 'express'
import { TenantId } from '../../core/decorators/tenant.decorator'
import { UserId } from '../../core/decorators/user.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { LoggerService } from '../../core/logger/logger.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { DomainException } from '../../domain/shared/domain-exception'
import { ScaricaXfirUseCase } from '../../application/rentri/scarica-xfir.use-case'
import { ValidaXfirUseCase } from '../../application/rentri/valida-xfir.use-case'
import { LeggiXfirArchiviatoUseCase } from '../../application/rentri/leggi-xfir-archiviato.use-case'
import { ElencaXfirUseCase } from '../../application/rentri/elenca-xfir.use-case'
import { XfirArchiviatoSintesi } from '../../application/rentri/xfir-rentri.port'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` degli xFIR che l'interfaccia deve poter distinguere come CONFLITTO (409): l'ente non ha (ancora) l'xFIR, non
 * lo consente, il file non e' archiviabile o la validazione non ha concluso. Il messaggio e' gia' scritto per
 * l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'FIR_NON_LEGATO_RENTRI',
  'XFIR_NON_DISPONIBILE',
  'XFIR_NON_TROVATO',
  'XFIR_NON_CONSENTITO',
  'XFIR_NON_VALIDO',
  'XFIR_TROPPO_GRANDE',
  'XFIR_VALIDAZIONE_NON_CONCLUSA',
  'XFIR_VALIDAZIONE_NON_TROVATA',
  'XFIR_VALIDAZIONE_ESITO_ILLEGGIBILE',
])

/** Vista di una versione archiviata per l'interfaccia: mai il contenuto ne' gli id interni del tenant. */
export interface XfirVista {
  id: string
  numeroFir: string
  sha256: string
  dimensione: number
  nomeFile: string | null
  statoFormulario: string | null
  scaricatoIl: Date
  origine: 'AUTOMATICO' | 'MANUALE'
  /** `null` se non ancora validato dall'ente. */
  validazione: {
    valido: boolean
    messaggi: { campo?: string; tipo?: string; codice_messaggio?: string }[]
    validatoIl: Date | null
  } | null
}

export interface EsitoValidazioneXfirVista {
  valido: boolean
  messaggi: { campo?: string; tipo?: string; codice_messaggio?: string }[]
  scaricatoOra: boolean
  xfir: XfirVista
}

function vista(x: XfirArchiviatoSintesi): XfirVista {
  return {
    id: x.id,
    numeroFir: x.numeroFir,
    sha256: x.sha256,
    dimensione: x.dimensione,
    nomeFile: x.nomeFile,
    statoFormulario: x.statoFormulario,
    scaricatoIl: x.scaricatoIl,
    origine: x.origine,
    validazione: x.esitoValidazione
      ? {
          valido: !x.esitoValidazione.errore,
          messaggi: x.esitoValidazione.validazione,
          validatoIl: x.validatoIl,
        }
      : null,
  }
}

/**
 * xFIR del formulario RENTRI (FIR in viaggio, P9): scarica (e archivia), elenca le versioni archiviate, fa validare
 * all'ente. Controller DEDICATO sullo stesso prefisso `rentri/fir` del ciclo di vita.
 *
 * Autorizzazione: le rotte che chiamano l'ente (scarica, valida) seguono la politica del ciclo di vita (nessun
 * VIEWER) e verificano il ruolo effettivo nell'azienda selezionata. Le rotte di SOLA LETTURA LOCALE (elenco delle
 * versioni e download di una versione archiviata) ammettono anche il VIEWER: non toccano l'ente.
 */
@ApiTags('RENTRI FIR Lifecycle')
@ApiBearerAuth()
@Controller('rentri/fir')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class RentriXfirController {
  constructor(
    private readonly scaricaXfir: ScaricaXfirUseCase,
    private readonly validaXfir: ValidaXfirUseCase,
    private readonly elencaXfir: ElencaXfirUseCase,
    private readonly leggiXfir: LeggiXfirArchiviatoUseCase,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {
    this.logger.setContext('RentriXfirController')
  }

  /**
   * Scarica l'xFIR dall'ente, lo archivia (se e' una versione nuova) e lo restituisce come stream: l'utente non
   * contatta mai il portale RENTRI. Con `identificativoDestinatario` l'ente restituisce solo le informazioni coperte
   * da firme riconducibili a quel destinatario: un file parziale, consegnato ma NON archiviato.
   */
  @Get(':id/xfir')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: "Scarica l'xFIR del formulario",
    description:
      "Scarica l'xFIR dall'ente, ne archivia la versione e lo trasmette come file ZIP (ASiC-E): nessun redirect al portale.",
  })
  @ApiResponse({ status: 200, description: 'File xFIR (ZIP)' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'FIR_NON_LEGATO_RENTRI, XFIR_NON_DISPONIBILE, XFIR_NON_TROVATO, XFIR_NON_CONSENTITO, XFIR_NON_VALIDO o XFIR_TROPPO_GRANDE',
  })
  async scarica(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any,
    @Res() res: Response,
    @Query('identificativoDestinatario') identificativoDestinatario?: string
  ): Promise<void> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    if (
      identificativoDestinatario !== undefined &&
      !/^[A-Za-z0-9]{1,20}$/.test(identificativoDestinatario)
    ) {
      throw new BadRequestException(
        "L'identificativo del destinatario deve essere di 1-20 lettere o cifre."
      )
    }
    this.logger.debug('Download xFIR RENTRI richiesto', { firId, tenantId, userId })

    let esito: Awaited<ReturnType<ScaricaXfirUseCase['execute']>>
    try {
      esito = await this.scaricaXfir.execute({
        firId,
        tenantId,
        origine: 'MANUALE',
        identificativoDestinatario,
      })
    } catch (error: any) {
      this.registraErrore('Download xFIR RENTRI non riuscito', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }

    this.inviaZip(res, esito.nomeFile, esito.contenuto)
  }

  /** Le versioni dell'xFIR archiviate (dalla piu' recente), con l'esito dell'ultima validazione. Nessuna chiamata all'ente. */
  @Get(':id/xfir/versioni')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: "Versioni dell'xFIR archiviate per il formulario" })
  @ApiResponse({ status: 200, description: 'Elenco, anche vuoto' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async versioni(@Param('id') firId: string, @TenantId() tenantId: string): Promise<XfirVista[]> {
    try {
      return (await this.elencaXfir.execute(firId, tenantId)).map(vista)
    } catch (error: any) {
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * Scarica dall'ARCHIVIO LOCALE una versione dell'xFIR gia' salvata (`versioni/:xfirId/contenuto`) o, con
   * `ultima/contenuto`, la piu' recente. Nessuna chiamata all'ente: serve quando l'ente e' giu' o non consente piu'
   * il download. Ammesso anche il VIEWER (sola lettura).
   */
  @Get(':id/xfir/versioni/ultima/contenuto')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({
    summary: "Scarica l'ultima versione archiviata dell'xFIR (senza chiamare l'ente)",
  })
  @ApiResponse({ status: 200, description: "File xFIR (ZIP) dall'archivio" })
  @ApiResponse({ status: 404, description: 'FIR o xFIR archiviato non trovato' })
  async scaricaUltimaArchiviata(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @Res() res: Response
  ): Promise<void> {
    await this.trasmettiArchiviata(firId, tenantId, undefined, res)
  }

  @Get(':id/xfir/versioni/:xfirId/contenuto')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: "Scarica una versione archiviata dell'xFIR (senza chiamare l'ente)" })
  @ApiResponse({ status: 200, description: "File xFIR (ZIP) dall'archivio" })
  @ApiResponse({ status: 404, description: 'FIR o xFIR archiviato non trovato' })
  async scaricaVersioneArchiviata(
    @Param('id') firId: string,
    @Param('xfirId', ParseUUIDPipe) xfirId: string,
    @TenantId() tenantId: string,
    @Res() res: Response
  ): Promise<void> {
    await this.trasmettiArchiviata(firId, tenantId, xfirId, res)
  }

  private async trasmettiArchiviata(
    firId: string,
    tenantId: string,
    xfirId: string | undefined,
    res: Response
  ): Promise<void> {
    let xfir: Awaited<ReturnType<LeggiXfirArchiviatoUseCase['execute']>>
    try {
      xfir = await this.leggiXfir.execute(firId, tenantId, xfirId)
    } catch (error: any) {
      throw this.mappaErroreDominio(error)
    }
    this.inviaZip(res, xfir.nomeFile ?? `xFIR-${xfir.numeroFir}.zip`, xfir.contenuto)
  }

  private inviaZip(res: Response, nomeFile: string, contenuto: Buffer): void {
    res.set({
      'Content-Type': 'application/zip',
      // Il nome arriva dall'ente: si tiene solo un insieme sicuro di caratteri (niente virgolette ne' a capo).
      'Content-Disposition': `attachment; filename="${nomeFile.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
      'Content-Length': contenuto.length,
    })
    res.send(contenuto)
  }

  /**
   * Fa validare all'ente l'ultimo xFIR archiviato (lo scarica prima se non c'e'). L'esito resta sulla versione.
   * La validazione e' solo quella dell'ente: in locale non si legge il contenuto dello ZIP.
   */
  @Post(':id/xfir/valida')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: "Valida l'xFIR del formulario presso l'ente",
    description:
      "Invia l'ultimo xFIR archiviato alla validazione dell'ente e salva l'esito sulla versione.",
  })
  @ApiResponse({ status: 201, description: 'Esito della validazione' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'XFIR_NON_DISPONIBILE, XFIR_NON_CONSENTITO o XFIR_VALIDAZIONE_NON_CONCLUSA (riprova)',
  })
  async valida(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoValidazioneXfirVista> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Validazione xFIR RENTRI richiesta', { firId, tenantId, userId })

    try {
      const esito = await this.validaXfir.execute({ firId, tenantId })
      return {
        valido: esito.valido,
        messaggi: esito.validazione,
        scaricatoOra: esito.scaricatoOra,
        xfir: vista(esito.xfir),
      }
    } catch (error: any) {
      this.registraErrore('Validazione xFIR RENTRI non riuscita', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }
  }

  /** Gli errori di dominio attesi (409, 404...) sono `warn` senza stack; `error` solo per gli imprevisti. */
  private registraErrore(
    messaggio: string,
    error: unknown,
    contesto: Record<string, string>
  ): void {
    if (error instanceof DomainException) {
      this.logger.warn(messaggio, { ...contesto, codice: error.code })
    } else {
      this.logger.error(messaggio, error as Error, contesto)
    }
  }

  private mappaErroreDominio(error: unknown): Error {
    if (!(error instanceof DomainException)) {
      return error as Error
    }
    if (error.code === 'NOT_FOUND') {
      return new NotFoundException(error.message)
    }
    if (error.code === 'UNAUTHORIZED') {
      return new UnauthorizedException(error.message)
    }
    if (error.code === 'BUSINESS_RULE_VIOLATION') {
      const rule = error.metadata?.rule as string | undefined
      if (rule && RULE_CONFLITTO.has(rule)) {
        return new ConflictException({
          statusCode: 409,
          codice: rule,
          error: rule,
          message: error.metadata?.details ?? error.message,
        })
      }
    }
    return new BadRequestException(error.message)
  }
}
