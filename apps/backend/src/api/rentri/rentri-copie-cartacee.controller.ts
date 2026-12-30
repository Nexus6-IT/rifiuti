import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger'
import type { Response } from 'express'
import { TenantId } from '../../core/decorators/tenant.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { LoggerService } from '../../core/logger/logger.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { DomainException } from '../../domain/shared/domain-exception'
import {
  FirBloccatoAllInvioError,
  descriviBloccoInvio,
} from '../../domain/fir/guardia-invio-rentri'
import { contentDisposition } from '../common/content-disposition'
import { nomeUtf8, FileMulter } from '../pese/allegato-upload'
import { leggiDatiMultipart } from '../pese/multipart-dati'
import {
  CaricaCopiaCartaceaUseCase,
  type ConfermaCopiaCartacea,
} from '../../application/rentri/carica-copia-cartacea.use-case'
import { AggiornaCopieCartaceeRentriUseCase } from '../../application/rentri/aggiorna-copie-cartacee-rentri.use-case'
import { traduciErroreEnte } from './traduci-errore-ente'
import { ConfermaCopiaCartaceaUseCase } from '../../application/rentri/conferma-copia-cartacea.use-case'
import {
  ScaricaCopiaCartaceaUseCase,
  type DocumentoCopiaCartacea,
} from '../../application/rentri/scarica-copia-cartacea.use-case'
import {
  CopiaCartaceaRentri,
  ICopieCartaceeRentriRepository,
  StatoCopiaCartacea,
  eEsitoIncerto,
  VersoCopiaCartacea,
} from '../../application/rentri/copie-cartacee-rentri.port'
import { CopiaCartaceaInterceptor } from './copia-cartacea-upload'
import {
  CaricaScansioneDto,
  ConfermaCaricamentoDto,
  DecidiCopiaCartaceaDto,
  InviaCopiaCartaceaDto,
  SalvaCopiaDifferitaDto,
} from './dto/copie-cartacee-rentri.dto'
import { AnnullaCopiaDifferitaUseCase } from '../../application/rentri/continuita/copie-differite/annulla-copia-differita.use-case'
import { CaricaCopiaDifferitaUseCase } from '../../application/rentri/continuita/copie-differite/carica-copia-differita.use-case'
import {
  STATI_COPIA_DIFFERITA,
  type CopiaDifferitaMeta,
} from '../../application/rentri/continuita/copie-differite/copia-differita'
import { CopieDifferiteRepository } from '../../application/rentri/continuita/copie-differite/copie-differite.repository'
import { SalvaCopiaDifferitaUseCase } from '../../application/rentri/continuita/copie-differite/salva-copia-differita.use-case'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` delle copie cartacee che l'interfaccia deve poter distinguere come CONFLITTO (409): il messaggio e' gia'
 * scritto per l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'UNITA_LOCALE_MANCANTE',
  'CODICE_FISCALE_MANCANTE',
  'COPIA_CARTACEA_FILE_VUOTO',
  'COPIA_CARTACEA_FILE_TROPPO_GRANDE',
  'COPIA_CARTACEA_TIPO_NON_AMMESSO',
  'COPIA_CARTACEA_DATI_NON_VALIDI',
  'COPIA_CARTACEA_SOLO_TRASPORTATORE',
  'COPIA_CARTACEA_DIGITALE_GIA_CARICATA',
  'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
  'COPIA_CARTACEA_NON_CONSENTITA',
  'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
  'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
  'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE',
  'COPIA_CARTACEA_DA_VERIFICARE',
  'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
  'COPIA_CARTACEA_SCELTA_NON_VALIDA',
  'COPIA_CARTACEA_NON_RICEVUTA',
  'COPIA_CARTACEA_NON_CONFERMATA',
  'COPIA_CARTACEA_NON_DISPONIBILE',
  'COPIA_CARTACEA_DOCUMENTO_NON_VALIDO',
  // Scansioni salvate in continuita' (pila 14, P3a).
  'CONTINUITA_NON_ATTIVA',
  'COPIA_DIFFERITA_FIR_NON_IDONEO',
  'COPIA_DIFFERITA_GIA_SALVATA',
  'COPIA_DIFFERITA_NON_CARICABILE',
  'COPIA_DIFFERITA_IN_CORSO',
  'COPIA_DIFFERITA_FIR_ANNULLATO',
  'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA',
  'COPIA_DIFFERITA_DA_CONFERMARE',
])

const TIPI_DICHIARATI = ['application/pdf', 'image/jpeg', 'image/png']
const VERSI: readonly VersoCopiaCartacea[] = ['CARICATA', 'RICEVUTA']
const STATI: readonly StatoCopiaCartacea[] = ['CARICATA', 'DA_CONFERMARE', 'CONFERMATA', 'RESPINTA']

/** Vista di una copia cartacea per l'interfaccia: mai l'impronta, il tenant o l'identificativo dell'ente. */
export interface CopiaCartaceaVista {
  id: string
  firId: string | null
  numeroFir: string
  verso: CopiaCartaceaRentri['verso']
  ruolo: CopiaCartaceaRentri['ruolo']
  stato: CopiaCartaceaRentri['stato']
  nomeFile: string | null
  mime: CopiaCartaceaRentri['mime']
  dimensioneByte: number | null
  dataEmissione: Date | null
  produttoreDenominazione: string | null
  caricataIl: Date | null
  confermataIl: Date | null
  rilevataIl: Date
}

function vista(c: CopiaCartaceaRentri): CopiaCartaceaVista {
  return {
    id: c.id,
    firId: c.firId,
    numeroFir: c.numeroFir,
    verso: c.verso,
    ruolo: c.ruolo,
    stato: c.stato,
    nomeFile: c.nomeFile,
    mime: c.mime,
    dimensioneByte: c.dimensioneByte,
    dataEmissione: c.dataEmissione,
    produttoreDenominazione: c.produttoreDenominazione,
    caricataIl: c.caricataIl,
    confermataIl: c.confermataIl,
    rilevataIl: c.rilevataIl,
  }
}

/** La conferma dell'utente con il suo id, per l'audit; assente se non ne ha data nessuna. */
function confermaDi(
  req: { user?: { id?: unknown } },
  dto: ConfermaCaricamentoDto | undefined
): ConfermaCopiaCartacea | undefined {
  if (!dto) return undefined
  return { ...dto, userId: typeof req.user?.id === 'string' ? req.user.id : null }
}

/** Vista di una scansione salvata in continuita': mai il file, i dati dei soggetti o l'impronta. */
export interface CopiaDifferitaVista {
  id: string
  firId: string
  numeroFir: string
  nomeFile: string
  mime: CopiaDifferitaMeta['mime']
  dimensioneByte: number
  stato: CopiaDifferitaMeta['stato']
  erroreCodice: string | null
  salvataIl: Date
  caricataIl: Date | null
  /** Perche' la scansione non serve piu' (`FIR_ANNULLATO`, `COPIA_GIA_CARICATA`, `NON_DOVUTA`), o `null`. */
  avviso: CopiaDifferitaMeta['avviso']
}

function vistaDifferita(c: CopiaDifferitaMeta): CopiaDifferitaVista {
  return {
    id: c.id,
    firId: c.firId,
    numeroFir: c.numeroFir,
    nomeFile: c.nomeFile,
    mime: c.mime,
    dimensioneByte: c.dimensioneByte,
    stato: c.stato,
    erroreCodice: c.erroreCodice,
    salvataIl: c.salvataIl,
    caricataIl: c.caricataIl,
    avviso: c.avviso,
  }
}

/**
 * Copie cartacee del FIR (FIR in viaggio, P11): il trasportatore carica la scansione del formulario cartaceo; gli
 * altri soggetti la confermano o la respingono e possono scaricarla. Stanno nella pagina RENTRI, non nel dettaglio FIR:
 * una copia cartacea puo' riguardare un formulario senza dettaglio digitale. Nessuna chiamata all'ente all'apertura
 * dell'elenco (solo dati locali); l'ente si interroga con «Controlla le copie».
 *
 * Autorizzazione: stessa politica del ciclo di vita (nessun VIEWER sulle operazioni) e, per le rotte che chiamano
 * l'ente, il ruolo effettivo nell'azienda selezionata. Il file non viene mai scritto nei log.
 */
@ApiTags('RENTRI FIR Lifecycle')
@ApiBearerAuth()
@Controller('rentri/copie-cartacee')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class RentriCopieCartaceeController {
  constructor(
    private readonly caricaCopia: CaricaCopiaCartaceaUseCase,
    private readonly aggiornaCopie: AggiornaCopieCartaceeRentriUseCase,
    private readonly confermaCopia: ConfermaCopiaCartaceaUseCase,
    private readonly scaricaCopia: ScaricaCopiaCartaceaUseCase,
    private readonly copie: ICopieCartaceeRentriRepository,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService,
    private readonly salvaDifferita: SalvaCopiaDifferitaUseCase,
    private readonly caricaDifferita: CaricaCopiaDifferitaUseCase,
    private readonly annullaDifferita: AnnullaCopiaDifferitaUseCase,
    private readonly copieDifferite: CopieDifferiteRepository
  ) {
    this.logger.setContext('RentriCopieCartaceeController')
  }

  /** Le copie cartacee dell'azienda (caricate e ricevute), dai dati locali: nessuna chiamata all'ente. */
  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Copie cartacee del FIR, caricate e ricevute (dati locali)' })
  @ApiResponse({ status: 200, description: 'Elenco, anche vuoto' })
  async elenco(
    @TenantId() tenantId: string,
    @Query('verso') verso?: string,
    @Query('stato') stato?: string
  ): Promise<CopiaCartaceaVista[]> {
    if (verso && !VERSI.includes(verso as VersoCopiaCartacea)) {
      throw new BadRequestException('Il verso è CARICATA o RICEVUTA.')
    }
    if (stato && !STATI.includes(stato as StatoCopiaCartacea)) {
      throw new BadRequestException('Stato non valido.')
    }
    const righe = await this.copie.elenca(tenantId, {
      verso: verso as VersoCopiaCartacea | undefined,
      stato: stato as StatoCopiaCartacea | undefined,
    })
    return righe.filter(c => !eEsitoIncerto(c)).map(vista)
  }

  /**
   * Scansioni del FIR cartaceo salvate in continuita' (pila 14, P3a): dati locali, nessuna chiamata all'ente, mai il
   * file. Dichiarate prima delle rotte con `:id` per non essere scambiate per un identificativo.
   */
  @Get('differite')
  @ApiOperation({ summary: 'Scansioni salvate in continuità (dati locali, senza file)' })
  @ApiResponse({ status: 200, description: 'Elenco, anche vuoto' })
  async elencoDifferite(
    @TenantId() tenantId: string,
    @Query('stato') stato?: string
  ): Promise<CopiaDifferitaVista[]> {
    const ammessi = STATI_COPIA_DIFFERITA as readonly string[]
    if (stato && !ammessi.includes(stato)) throw new BadRequestException('Stato non valido.')
    const righe = await this.copieDifferite.elenca(tenantId, {
      stati: stato ? [stato as CopiaDifferitaMeta['stato']] : undefined,
    })
    return righe.map(vistaDifferita)
  }

  /**
   * «Salva la scansione» in continuita': stesso multipart del caricamento (file `copia` + campo `dati`, che qui porta
   * anche `firId`). Nessuna chiamata all'ente: la rotta NON e' bloccata in continuita', anzi la richiede.
   */
  @Post('differite')
  @UseInterceptors(CopiaCartaceaInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        copia: { type: 'string', format: 'binary', description: 'PDF, JPG o PNG, max 5 MB' },
        dati: {
          type: 'string',
          description: 'JSON di SalvaCopiaDifferitaDto (CaricaCopiaCartaceaDto + firId, max 16 kB)',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Salva la scansione del FIR cartaceo in continuità RENTRI',
    description:
      'Solo con la continuità accesa e per un FIR cartaceo del periodo di cui l’azienda è trasportatore. Controlla in locale le condizioni del contratto prima di salvare. La scansione si carica all’ente al ritorno del servizio.',
  })
  @ApiResponse({ status: 201, description: 'Scansione salvata' })
  @ApiResponse({
    status: 409,
    description: 'CONTINUITA_NON_ATTIVA, COPIA_DIFFERITA_*, COPIA_CARTACEA_*',
  })
  async salvaScansione(
    @TenantId() tenantId: string,
    @Req() req: any,
    @Body('dati') grezzo: unknown,
    @UploadedFile() file?: FileMulter
  ): Promise<{ scansione: CopiaDifferitaVista }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    if (!file?.buffer) throw new BadRequestException('Manca il file della copia cartacea.')
    const dati = await leggiDatiMultipart(SalvaCopiaDifferitaDto, grezzo)
    // Nel log solo il contesto: mai il file, il suo nome o i codici fiscali.
    this.logger.debug('Salvataggio scansione in continuità richiesto', {
      tenantId,
      dimensioneByte: file.size,
    })
    try {
      const salvata = await this.salvaDifferita.execute({
        tenantId,
        userId: typeof req.user?.id === 'string' ? req.user.id : null,
        firId: dati.firId,
        file: {
          nomeFile: nomeUtf8(file.originalname),
          contenuto: file.buffer,
          mimeDichiarato: TIPI_DICHIARATI.includes(file.mimetype) ? file.mimetype : null,
        },
        numeroFir: dati.numeroFir.trim(),
        dataEmissione: new Date(dati.dataEmissione),
        produttore: dati.produttore,
        trasportatori: dati.trasportatori,
        intermediari: dati.intermediari,
        note: dati.note,
      })
      return { scansione: vistaDifferita(salvata) }
    } catch (error) {
      this.registraErrore('Salvataggio scansione in continuità non riuscito', error, { tenantId })
      throw this.mappaErrore(error)
    }
  }

  /** «Carica la scansione salvata» all'ente: a continuita' chiusa (in continuita' risponde 409 `RENTRI_IN_CONTINUITA`). */
  @Post('differite/:id/carica')
  @BloccatoInContinuita()
  @ApiOperation({ summary: 'Carica all’ente la scansione salvata in continuità' })
  @ApiResponse({ status: 201, description: 'Scansione caricata, file cancellato' })
  @ApiResponse({ status: 404, description: 'Scansione non trovata' })
  @ApiResponse({
    status: 409,
    description: 'RENTRI_IN_CONTINUITA, COPIA_DIFFERITA_*, COPIA_CARTACEA_*',
  })
  async caricaScansione(
    @Param('id', ParseUUIDPipe) id: string,
    @TenantId() tenantId: string,
    @Req() req: any,
    @Body() dto?: CaricaScansioneDto
  ): Promise<{ scansione: CopiaDifferitaVista | null; giaPresente: boolean }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      const esito = await this.caricaDifferita.execute(tenantId, id, confermaDi(req, dto?.conferma))
      const scansione = await this.copieDifferite.leggi(tenantId, id)
      return {
        scansione: scansione ? vistaDifferita(scansione) : null,
        giaPresente: esito.giaPresente,
      }
    } catch (error) {
      this.registraErrore('Caricamento scansione salvata non riuscito', error, {
        tenantId,
        copiaDifferitaId: id,
      })
      throw this.mappaErrore(error)
    }
  }

  /** «Elimina» la scansione salvata: diventa `ANNULLATA` e il file si cancella. */
  @Delete('differite/:id')
  @ApiOperation({ summary: 'Elimina la scansione salvata in continuità' })
  @ApiResponse({ status: 200, description: 'Scansione eliminata' })
  @ApiResponse({ status: 404, description: 'Scansione non trovata' })
  async eliminaScansione(
    @Param('id', ParseUUIDPipe) id: string,
    @TenantId() tenantId: string,
    @Req() req: any
  ): Promise<{ eliminata: true }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      await this.annullaDifferita.execute(tenantId, id)
      return { eliminata: true }
    } catch (error) {
      this.registraErrore('Eliminazione scansione salvata non riuscita', error, {
        tenantId,
        copiaDifferitaId: id,
      })
      throw this.mappaErrore(error)
    }
  }

  /** «Controlla le copie»: rilegge dall'ente le copie rese disponibili all'azienda e aggiorna il registro. */
  @Post('aggiorna')
  @BloccatoInContinuita()
  @ApiOperation({ summary: "Rilegge dall'ente le copie cartacee ricevute" })
  @ApiResponse({ status: 201, description: 'Copie aggiornate' })
  async aggiorna(
    @TenantId() tenantId: string,
    @Req() req: any
  ): Promise<{ lette: number; daConfermare: number; copie: CopiaCartaceaVista[] }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      const esito = await this.aggiornaCopie.execute(tenantId)
      const copie = await this.copie.elenca(tenantId)
      return {
        lette: esito.lette,
        daConfermare: esito.daConfermare.length,
        copie: copie.filter(c => !eEsitoIncerto(c)).map(vista),
      }
    } catch (error) {
      this.registraErrore('Aggiornamento copie cartacee RENTRI non riuscito', error, {
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** «Carica la copia cartacea»: il trasportatore invia la scansione (multipart: file `copia` + campo `dati`). */
  @Post()
  @BloccatoInContinuita()
  @UseInterceptors(CopiaCartaceaInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        copia: { type: 'string', format: 'binary', description: 'PDF, JPG o PNG, max 5 MB' },
        dati: { type: 'string', description: 'JSON di InviaCopiaCartaceaDto (max 16 kB)' },
      },
    },
  })
  @ApiOperation({
    summary: "Carica la copia del FIR cartaceo presso l'ente (trasportatore)",
    description:
      'Controlla in locale le condizioni del contratto (PDF/JPG/PNG dal contenuto, max 5 MB, dati minimi) prima di inviare. La stessa scansione per lo stesso FIR non si ricarica (`giaPresente`).',
  })
  @ApiResponse({ status: 201, description: 'Copia registrata' })
  @ApiResponse({
    status: 409,
    description: 'COPIA_CARTACEA_* (messaggio già scritto per l’utente)',
  })
  async carica(
    @TenantId() tenantId: string,
    @Req() req: any,
    @Body('dati') grezzo: unknown,
    @UploadedFile() file?: FileMulter
  ): Promise<{ copia: CopiaCartaceaVista; giaPresente: boolean }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    if (!file?.buffer) throw new BadRequestException('Manca il file della copia cartacea.')
    const dati = await leggiDatiMultipart(InviaCopiaCartaceaDto, grezzo)
    // Nel log solo il contesto: mai il file, il suo nome o i codici fiscali.
    this.logger.debug('Caricamento copia cartacea RENTRI richiesto', {
      tenantId,
      dimensioneByte: file.size,
    })
    try {
      const esito = await this.caricaCopia.execute({
        tenantId,
        file: {
          nomeFile: nomeUtf8(file.originalname),
          contenuto: file.buffer,
          mimeDichiarato: TIPI_DICHIARATI.includes(file.mimetype) ? file.mimetype : null,
        },
        numeroFir: dati.numeroFir.trim(),
        dataEmissione: new Date(dati.dataEmissione),
        produttore: dati.produttore,
        trasportatori: dati.trasportatori,
        intermediari: dati.intermediari,
        note: dati.note,
        conferma: confermaDi(req, dati.conferma),
      })
      return { copia: vista(esito.copia), giaPresente: esito.giaPresente }
    } catch (error) {
      this.registraErrore('Caricamento copia cartacea RENTRI non riuscito', error, {
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** Conferma (predefinito) o respinge una copia ricevuta. Sempre un gesto dell'utente. */
  @Post(':id/conferma')
  @BloccatoInContinuita()
  @ApiOperation({ summary: 'Conferma o respinge una copia cartacea ricevuta' })
  @ApiResponse({ status: 201, description: 'Decisione registrata (giaDecisa se lo era già)' })
  @ApiResponse({ status: 404, description: 'Copia non trovata' })
  @ApiResponse({ status: 409, description: 'COPIA_CARTACEA_NON_CONSENTITA, ...' })
  async conferma(
    @Param('id', ParseUUIDPipe) copiaId: string,
    @TenantId() tenantId: string,
    @Req() req: any,
    @Body() dto: DecidiCopiaCartaceaDto
  ): Promise<{ copia: CopiaCartaceaVista; giaDecisa: boolean }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      const esito = await this.confermaCopia.execute({
        tenantId,
        copiaId,
        respingi: dto?.respingi === true,
      })
      return { copia: vista(esito.copia), giaDecisa: esito.giaDecisa }
    } catch (error) {
      this.registraErrore('Conferma copia cartacea RENTRI non riuscita', error, {
        tenantId,
        copiaId,
      })
      throw this.mappaErrore(error)
    }
  }

  /**
   * Il documento di una copia presso l'ente che WasteFlow non ha registrata, per dire se e' quella giusta. Dichiarata
   * prima di `:id/documento`.
   */
  @Get('da-riconoscere/documento')
  @BloccatoInContinuita()
  @ApiOperation({ summary: 'Scarica una copia presso l’ente ancora da riconoscere' })
  @ApiResponse({ status: 200, description: 'PDF, JPG o PNG' })
  async documentoDaRiconoscere(
    @Query('identificativo') identificativo: string,
    @TenantId() tenantId: string,
    @Req() req: any,
    @Res() res: Response
  ): Promise<void> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    // Finisce in un percorso verso l'ente: codificato, e mai un segmento di soli punti.
    if (
      typeof identificativo !== 'string' ||
      identificativo.length > 200 ||
      /^\.*$|[/\\]/.test(identificativo)
    ) {
      throw new BadRequestException('La copia indicata non è valida.')
    }
    try {
      this.consegna(res, await this.scaricaCopia.daRiconoscere(tenantId, identificativo))
    } catch (error) {
      this.registraErrore('Download copia cartacea da riconoscere non riuscito', error, {
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  private consegna(res: Response, doc: DocumentoCopiaCartacea): void {
    res.set({
      'Content-Type': doc.mime,
      'Content-Disposition': contentDisposition('attachment', doc.nomeFile),
      'Content-Length': doc.contenuto.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    res.send(doc.contenuto)
  }

  /** Il documento della copia, chiesto all'ente a ogni richiesta e controllato prima di consegnarlo. */
  @Get(':id/documento')
  @ApiOperation({ summary: 'Scarica il documento della copia cartacea' })
  @ApiResponse({ status: 200, description: 'PDF, JPG o PNG' })
  @ApiResponse({ status: 404, description: 'Copia non trovata' })
  async documento(
    @Param('id', ParseUUIDPipe) copiaId: string,
    @TenantId() tenantId: string,
    @Req() req: any,
    @Res() res: Response
  ): Promise<void> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      this.consegna(res, await this.scaricaCopia.execute(tenantId, copiaId))
    } catch (error) {
      this.registraErrore('Download copia cartacea RENTRI non riuscito', error, {
        tenantId,
        copiaId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** Un rifiuto di dominio (409) e' un esito atteso: solo avviso e solo il codice, mai il testo dell'ente. */
  private registraErrore(
    messaggio: string,
    error: unknown,
    contesto: Record<string, unknown>
  ): void {
    if (error instanceof DomainException) {
      this.logger.warn(messaggio, { ...contesto, codice: error.metadata?.rule })
    } else {
      this.logger.error(messaggio, error as Error, contesto)
    }
  }

  private mappaErrore(error: unknown): Error {
    if (error instanceof FirBloccatoAllInvioError) {
      const { codice, messaggio } = descriviBloccoInvio(error)
      return new ConflictException({ statusCode: 409, codice, error: codice, message: messaggio })
    }
    if (!(error instanceof DomainException)) {
      return traduciErroreEnte(error)
    }
    if (error.code === 'NOT_FOUND') return new NotFoundException(error.message)
    if (error.code === 'UNAUTHORIZED') return new UnauthorizedException(error.message)
    if (error.code === 'BUSINESS_RULE_VIOLATION') {
      const rule = error.metadata?.rule as string | undefined
      if (rule && RULE_CONFLITTO.has(rule)) {
        return new ConflictException({
          statusCode: 409,
          codice: rule,
          // Il filtro globale espone `error`: e' il codice che legge l'interfaccia.
          error: rule,
          message: error.metadata?.details ?? error.message,
          // Le copie presso l'ente fra cui l'utente riconosce la sua, o cio' che la conferma rimanda.
          ...(error.metadata?.copie ? { details: { copie: error.metadata.copie } } : {}),
          ...(error.metadata?.conferma ? { details: { conferma: error.metadata.conferma } } : {}),
        })
      }
    }
    return new BadRequestException(error.message)
  }
}
