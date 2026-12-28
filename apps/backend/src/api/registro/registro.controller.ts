/**
 * Registro Cronologico Controller — REST API
 * Registro di carico e scarico rifiuti (art. 190 D.Lgs 152/2006, DM 59/2023).
 */

import { Throttle } from '@nestjs/throttler'
import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  Param,
  Put,
  Delete,
  Req,
  ParseUUIDPipe,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UseGuards,
} from '@nestjs/common'
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RegistraMovimentoUseCase } from '../../application/registro/use-cases/registra-movimento.use-case'
import { ListMovimentiHandler } from '../../application/registro/queries/list-movimenti.handler'
import { RegistraMovimentoCommand } from '../../application/registro/commands/registra-movimento.command'
import { ListMovimentiQuery } from '../../application/registro/queries/list-movimenti.query'
import { RegistraMovimentoDto, ListMovimentiDto } from './dtos/registra-movimento.dto'
import { ImpostaProgressivoInizialeDto } from './dtos/progressivo-iniziale.dto'
import { CreaGiacenzaInizialeDto, ModificaGiacenzaInizialeDto } from './dtos/giacenza-iniziale.dto'
import { RegistroIdQueryDto } from './dtos/registro-id-query.dto'
import {
  AnnullaMovimentoDto,
  RettificaMovimentoDto,
  VerificaCatenaQueryDto,
} from './dtos/correggi-movimento.dto'
import {
  CorreggiMovimentoUseCase,
  EsitoCorrezione,
} from '../../application/registro/use-cases/correggi-movimento.use-case'
import {
  EsitoVerificaCatena,
  VerificaCatenaRegistroService,
} from '../../application/registro/verifica-catena-registro.service'
import {
  RegistriService,
  RegistroNonTrovatoError,
  RegistroVista,
} from '../../application/registro/registri.service'
import { AvvisoRentriCorrezioneService } from '../../application/rentri/registro/avviso-rentri-correzione.service'
import { DomainError } from '../../core/domain/errors'
import {
  ProgressivoInizialeService,
  StatoProgressivoIniziale,
} from '../../application/registro/progressivo-iniziale.service'
import {
  EsitoCreazioneGiacenzaIniziale,
  GiacenzeInizialiService,
  GiacenzaInizialeVista,
  ElencoGiacenzeIniziali,
} from '../../application/registro/giacenze-iniziali.service'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { annoSolareItaliano } from '../../core/time/anno-italiano'
import { RuoloApplicativo, RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { aIstanteDelPeriodo, daIstanteDelPeriodo } from '../../core/time/anno-italiano'

/**
 * Ruoli EFFETTIVI (nell'azienda selezionata, A-C-06) che possono registrare movimenti e
 * impostare il progressivo iniziale (C-W-02). La decisione e' presa nel
 * controller sul ruolo effettivo, non con `@Roles`.
 */
export const RUOLI_REGISTRAZIONE: readonly RuoloApplicativo[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']
export const RUOLI_PROGRESSIVO_INIZIALE: readonly RuoloApplicativo[] = ['SUPER_ADMIN', 'ADMIN']

@ApiTags('registro')
@Controller('registro')
@RichiedeModulo('registro')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class RegistroController {
  constructor(
    private readonly registraMovimentoUseCase: RegistraMovimentoUseCase,
    private readonly listMovimentiHandler: ListMovimentiHandler,
    private readonly progressivoIniziale: ProgressivoInizialeService,
    private readonly membership: RuoloEffettivoService,
    private readonly registri: RegistriService,
    private readonly giacenzeIniziali: GiacenzeInizialiService,
    private readonly correggiMovimento: CorreggiMovimentoUseCase,
    private readonly verificaCatena: VerificaCatenaRegistroService,
    private readonly avvisoRentri: AvvisoRentriCorrezioneService
  ) {}

  /**
   * Registra un movimento di carico o scarico nel registro cronologico.
   * Assegna automaticamente il numero progressivo per l'anno corrente.
   * Calcola e persiste l'hash SHA-256 di vidimazione digitale (DM 59/2023).
   *
   * Per gli SCARICO verifica preventivamente che la giacenza del CER sia
   * sufficiente (anomaly detection: "scarico > carico" bloccante).
   */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Registra movimento di carico/scarico nel registro cronologico',
    description:
      'Art. 190 D.Lgs 152/2006 — DM 59/2023. Assegna numero progressivo per anno. ' +
      'Per SCARICO: verifica giacenza preventiva e blocca se insufficiente. ' +
      'Hash SHA-256 di vidimazione digitale calcolato e persistito automaticamente.',
  })
  @ApiResponse({
    status: 201,
    description: 'Movimento registrato con numero progressivo e hash vidimazione',
  })
  @ApiResponse({
    status: 400,
    description: 'Dati non validi o giacenza insufficiente (per SCARICO)',
  })
  @ApiResponse({
    status: 403,
    description: "Ruolo di sola consultazione nell'azienda selezionata",
  })
  async registra(@Body() dto: RegistraMovimentoDto, @Req() req: any) {
    // Azienda selezionata, non il tenant del token: la selezione arriva con l'header
    // `X-Tenant-ID` (validato dal `TenantSwitchInterceptor`) e `user.tenantId` resta il
    // tenant del token; scrivere lì metterebbe il movimento nel registro di un'altra azienda.
    const tenantId = requireRequestTenantId(req)
    if (!(await this.haRuolo(req, tenantId, RUOLI_REGISTRAZIONE))) {
      throw new ForbiddenException({
        message: "Solo un amministratore o un operatore dell'azienda può registrare movimenti.",
        error: 'REGISTRO_RISERVATO_OPERATORI',
      })
    }

    const movementDate = new Date(dto.movementDate)
    // La data di registrazione è l'istante in cui il movimento viene scritto (Decisione 10):
    // la assegna il server, quella eventualmente inviata dal client si ignora.
    const registrationDate = new Date()

    const command = new RegistraMovimentoCommand(
      tenantId,
      req.user.id,
      dto.type,
      movementDate,
      registrationDate,
      dto.causale,
      dto.cerCode,
      dto.wasteDescription,
      dto.quantity,
      dto.unit ?? 'KG',
      dto.wastePhysicalState,
      dto.wasteHazardClasses,
      dto.operationCode,
      dto.counterpartName,
      dto.counterpartAddress,
      dto.firId,
      dto.notes,
      dto.registroId,
      dto.legame,
      dto.counterpartSedeId
    )

    const result = await this.registraMovimentoUseCase.execute(command)

    if (result.isFailure) {
      throw new BadRequestException(result.error)
    }

    return result.value
  }

  /**
   * Lista paginata del registro cronologico con filtri.
   * Filtri disponibili: tipo (CARICO/SCARICO), CER, causale, periodo, FIR collegato.
   * Ordinamento: data operazione DESC.
   */
  // Lettura usata anche da pese (collega documento) e legami: basta una delle chiavi.
  @RichiedeModulo('registro', 'pese', 'contratti')
  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Lista registro cronologico carico/scarico',
    description:
      'Registro cronologico paginato con filtri per tipo, CER, causale, periodo e FIR. ' +
      'Ordinato per data operazione decrescente.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Lista movimenti paginata. Ogni riga porta anche tipoAnnotazione (ORDINARIA, RETTIFICA, ANNULLAMENTO), ' +
      'motivoAnnotazione, rettificaDi e correttoDa ({ progressiveNumber, progressiveYear, tipoAnnotazione } ' +
      'se esistono) e stato (VIGENTE, RETTIFICATO, ANNULLATO).',
  })
  async lista(@Query() dto: ListMovimentiDto, @Req() req: any) {
    // Aperta a ogni ruolo con accesso all'azienda selezionata (l'accesso lo verifica il
    // TenantSwitchInterceptor); si legge il registro dell'azienda selezionata.
    const result = await this.listMovimentiHandler.execute(this.queryMovimenti(dto, req))

    if (result.isFailure) {
      throw new BadRequestException(result.error)
    }

    return result.value
  }

  /** Tutti i movimenti dei filtri, senza pagine, per l'export PDF ed Excel. */
  @RichiedeModulo('registro')
  @Get('esporta')
  // Una richiesta porta fino a 20.000 movimenti: molto piu' costosa di una pagina.
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tutti i movimenti dei filtri per l’export',
    description:
      'Stessi filtri e stesse righe della lista, senza pagine (page e limit sono ignorati). Oltre il massimo ' +
      'risponde 400 e chiede di restringere i filtri: mai un elenco tagliato.',
  })
  @ApiResponse({ status: 200, description: '{ items }: le righe come nella lista paginata.' })
  @ApiResponse({ status: 400, description: 'Troppi movimenti per un solo export' })
  async esporta(@Query() dto: ListMovimentiDto, @Req() req: any) {
    const result = await this.listMovimentiHandler.esporta(this.queryMovimenti(dto, req))

    if (result.isFailure) {
      throw new BadRequestException(result.error)
    }

    return { items: result.value }
  }

  private queryMovimenti(dto: ListMovimentiDto, req: any): ListMovimentiQuery {
    return new ListMovimentiQuery(
      requireRequestTenantId(req),
      {
        type: dto.type,
        cerCode: dto.cerCode,
        causale: dto.causale,
        dataFrom: dto.dataFrom ? daIstanteDelPeriodo(dto.dataFrom) : undefined,
        dataTo: dto.dataTo ? aIstanteDelPeriodo(dto.dataTo) : undefined,
        firId: dto.firId,
        registroId: dto.registroId,
      },
      { page: dto.page ?? 1, limit: dto.limit ?? 20 }
    )
  }

  /**
   * Rettifica un'annotazione: ne scrive una NUOVA (mai un UPDATE) con i dati completi nuovi,
   * collegata alla corretta. Si rettifica solo la testa vigente della catena. Tipo, registro, FIR
   * e data di registrazione non si inviano: restano quelli dell'annotazione corretta.
   */
  @Post('movimenti/:id/rettifica')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Rettifica un movimento del registro con una nuova annotazione',
    description:
      'Sostituzione completa dei dati: il corpo porta tutti i campi di una registrazione tranne ' +
      'type, registroId, firId e registrationDate. Il movimento corretto resta nel registro, ' +
      'segnato come rettificato. Se la correzione tocca anni con MUD già presentato serve ' +
      'confermaAnnoPresentato=true.',
  })
  @ApiResponse({ status: 201, description: '{ movimento, avvisi[], avvisoRentri }' })
  @ApiResponse({ status: 400, description: 'Dati non validi o motivo non valido' })
  @ApiResponse({
    status: 403,
    description: "Ruolo di sola consultazione nell'azienda selezionata",
  })
  @ApiResponse({ status: 404, description: 'Movimento non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'Movimento già corretto (non è la testa vigente), giacenza che diventerebbe negativa, oppure MUD già presentato ' +
      '(error=REGISTRO_ANNO_MUD_PRESENTATO) senza conferma',
  })
  async rettifica(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RettificaMovimentoDto,
    @Req() req: any
  ): Promise<EsitoCorrezione & { avvisoRentri: string | null }> {
    const tenantId = requireRequestTenantId(req)
    await this.richiediRuoloRegistrazione(req, tenantId)
    const { motivo, confermaAnnoPresentato, movementDate, unit, legame, ...resto } = dto
    const esito = await this.correggiMovimento.rettifica({
      tenantId,
      userId: req.user.id,
      movimentoId: id,
      motivo,
      confermaAnnoPresentato,
      dati: { ...resto, movementDate: new Date(movementDate), unit: unit ?? 'KG' },
      // Blocco «Fatturazione» facoltativo (4.3b): senza, il legame segue la correzione da solo.
      legame,
    })
    return {
      ...esito,
      avvisoRentri: await this.avvisoRentri.calcola(tenantId, id, 'RETTIFICA'),
    }
  }

  /** Annulla un'annotazione con una nuova annotazione di ANNULLAMENTO (copia dei dati, mai DELETE). */
  @Post('movimenti/:id/annullamento')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Annulla un movimento del registro con una nuova annotazione',
    description:
      "Scrive un'annotazione di ANNULLAMENTO che copia i dati dell'originale e ne toglie gli " +
      'effetti sulla giacenza. Il movimento resta nel registro, segnato come annullato.',
  })
  @ApiResponse({ status: 201, description: '{ movimento, avvisi[], avvisoRentri }' })
  @ApiResponse({
    status: 400,
    description: 'Motivo non valido',
  })
  @ApiResponse({
    status: 403,
    description: "Ruolo di sola consultazione nell'azienda selezionata",
  })
  @ApiResponse({ status: 404, description: 'Movimento non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'Movimento già corretto, giacenza che diventerebbe negativa, oppure MUD già presentato (error=REGISTRO_ANNO_MUD_PRESENTATO) senza conferma',
  })
  async annulla(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AnnullaMovimentoDto,
    @Req() req: any
  ): Promise<EsitoCorrezione & { avvisoRentri: string | null }> {
    const tenantId = requireRequestTenantId(req)
    await this.richiediRuoloRegistrazione(req, tenantId)
    const esito = await this.correggiMovimento.annulla({
      tenantId,
      userId: req.user.id,
      movimentoId: id,
      motivo: dto.motivo,
      confermaAnnoPresentato: dto.confermaAnnoPresentato,
    })
    return {
      ...esito,
      avvisoRentri: await this.avvisoRentri.calcola(tenantId, id, 'ANNULLAMENTO'),
    }
  }

  /**
   * Verifica dell'integrità del registro di un anno (hash e numerazione). Riservata a chi
   * amministra l'azienda, come il progressivo iniziale. Sola lettura.
   */
  @Get('verifica-catena')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Verifica l'integrità del registro di un anno",
    description:
      'Ricalcola gli hash delle annotazioni e controlla che non manchino numeri. Si ferma al ' +
      'primo problema (primoErrore); le righe senza hash (storico) sono elencate a parte.',
  })
  @ApiResponse({
    status: 200,
    description: '{ registroId, anno, verificate, nonVerificabili[], primoErrore }',
  })
  @ApiResponse({ status: 400, description: 'Anno non valido o registro da indicare' })
  @ApiResponse({ status: 403, description: "Non amministratore nell'azienda selezionata" })
  @ApiResponse({ status: 404, description: 'registroId indicato inesistente' })
  async verificaCatenaRegistro(
    @Query() query: VerificaCatenaQueryDto,
    @Req() req: any
  ): Promise<EsitoVerificaCatena & { registroId: string; anno: number }> {
    const tenantId = requireRequestTenantId(req)
    if (!(await this.haRuolo(req, tenantId, RUOLI_PROGRESSIVO_INIZIALE))) {
      throw new ForbiddenException({
        message: "Solo un amministratore dell'azienda può verificare l'integrità del registro.",
        error: 'REGISTRO_VERIFICA_RISERVATA_AMMINISTRATORI',
      })
    }
    const annoMassimo = annoSolareItaliano(new Date()) + 1
    if (query.anno > annoMassimo) {
      throw new BadRequestException(`L'anno non può essere successivo al ${annoMassimo}.`)
    }
    let registro: RegistroVista
    try {
      registro = await this.registri.risolviInLettura(tenantId, query.registroId)
    } catch (err) {
      if (err instanceof RegistroNonTrovatoError && query.registroId) {
        throw new NotFoundException(err.message)
      }
      if (err instanceof DomainError) throw new BadRequestException(err.message)
      throw err
    }
    const esito = await this.verificaCatena.verifica(tenantId, registro.id, query.anno)
    return { registroId: registro.id, anno: query.anno, ...esito }
  }

  /**
   * Registri dell'azienda selezionata (uno per sede), in SOLA LETTURA: non ne crea. Aperta a
   * ogni ruolo con accesso all'azienda, come la lista. I registri nascono con
   * `POST registri/assicura` o alla prima registrazione.
   */
  // Lettura usata anche da giacenze, abbinamenti, pese e legami: basta una delle chiavi.
  @RichiedeModulo('registro', 'giacenze', 'pese', 'contratti')
  @Get('registri')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Registri dell'azienda (uno per sede), in sola lettura" })
  @ApiResponse({ status: 200, description: 'Elenco dei registri' })
  async elencaRegistri(@Req() req: any): Promise<RegistroVista[]> {
    return this.comeBadRequest(() => this.registri.elenca(requireRequestTenantId(req)))
  }

  /**
   * Crea i registri mancanti (uno per sede attiva) e lega quello senza sede alla principale.
   * Idempotente. Scrive, quindi solo i ruoli che possono registrare: un utente in sola
   * consultazione non scrive mai.
   */
  @Post('registri/assicura')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assicura un registro per ogni sede attiva (idempotente)' })
  @ApiResponse({ status: 200, description: 'Elenco dei registri' })
  @ApiResponse({ status: 403, description: "Ruolo di sola consultazione nell'azienda selezionata" })
  async assicuraRegistri(@Req() req: any): Promise<RegistroVista[]> {
    const tenantId = requireRequestTenantId(req)
    if (!(await this.haRuolo(req, tenantId, RUOLI_REGISTRAZIONE))) {
      throw new ForbiddenException({
        message: "Solo un amministratore o un operatore dell'azienda può registrare movimenti.",
        error: 'REGISTRO_RISERVATO_OPERATORI',
      })
    }
    return this.comeBadRequest(() => this.registri.assicuraRegistri(tenantId))
  }

  /**
   * Stato del progressivo iniziale del registro per l'anno (C-W-02), con quello che
   * serve al frontend per decidere se offrire l'impostazione: `haMovimenti` e
   * `puoImpostare` (ruolo effettivo nell'azienda selezionata), così il client non deve
   * dedurli da sé. `puoRegistrare` dice, con lo stesso ruolo, se mostrare la registrazione
   * di un movimento: chi è in sola consultazione riceverebbe comunque 403.
   */
  @Get('progressivo-iniziale/:anno')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Progressivo iniziale del registro per l'anno" })
  @ApiResponse({ status: 200, description: 'Stato del progressivo iniziale' })
  async leggiProgressivoIniziale(
    @Param('anno', ParseIntPipe) anno: number,
    @Req() req: any,
    @Query() query?: RegistroIdQueryDto
  ): Promise<StatoProgressivoIniziale & { puoImpostare: boolean; puoRegistrare: boolean }> {
    const tenantId = requireRequestTenantId(req)
    const stato = await this.progressivoIniziale.leggi(tenantId, anno, query?.registroId)
    const ruolo = await this.membership.ruoloEffettivo(req.user, tenantId)
    return {
      ...stato,
      puoImpostare: RUOLI_PROGRESSIVO_INIZIALE.includes(ruolo),
      puoRegistrare: RUOLI_REGISTRAZIONE.includes(ruolo),
    }
  }

  /**
   * Imposta il primo numero del registro dell'anno (C-W-02): una volta sola, per l'anno
   * in corso o il prossimo, prima del primo movimento dell'anno.
   */
  @Put('progressivo-iniziale/:anno')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Imposta il progressivo iniziale del registro per l'anno",
    description:
      'Per chi arriva da un altro programma a metà anno: il primo movimento registrato qui ' +
      'prende questo numero. Si imposta una volta sola, prima del primo movimento.',
  })
  @ApiResponse({ status: 200, description: 'Progressivo iniziale impostato' })
  @ApiResponse({ status: 400, description: "Anno diverso dall'anno in corso o dal prossimo" })
  @ApiResponse({ status: 403, description: "Non amministratore nell'azienda selezionata" })
  @ApiResponse({ status: 409, description: "Già impostato, o l'anno ha già movimenti" })
  async impostaProgressivoIniziale(
    @Param('anno', ParseIntPipe) anno: number,
    @Body() dto: ImpostaProgressivoInizialeDto,
    @Req() req: any,
    @Query() query?: RegistroIdQueryDto
  ): Promise<{ anno: number; primoProgressivo: number; registroId: string }> {
    const tenantId = requireRequestTenantId(req)
    if (!(await this.haRuolo(req, tenantId, RUOLI_PROGRESSIVO_INIZIALE))) {
      throw new ForbiddenException({
        message:
          "Solo un amministratore dell'azienda può impostare il progressivo iniziale del registro.",
        error: 'REGISTRO_PROGRESSIVO_RISERVATO_AMMINISTRATORI',
      })
    }
    return this.progressivoIniziale.imposta(
      tenantId,
      anno,
      dto.primoProgressivo,
      dto.motivo,
      req.user.id,
      query?.registroId
    )
  }

  /**
   * Giacenze iniziali (aperture) del registro (Fase 2 pezzo 2): lettura per chiunque legga il
   * registro; `puoImpostare` dice, col ruolo effettivo, se mostrare crea/modifica/elimina.
   * Un `registroId` esplicito inesistente è un 404; senza, vale il registro predefinito.
   */
  @Get('giacenze-iniziali')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Giacenze iniziali del registro' })
  @ApiResponse({
    status: 200,
    description:
      '{ registroId, puoImpostare, voci[] } (data come AAAA-MM-GG). `registroId` può essere ' +
      'null, con voci vuote, quando il registro non si determina (più registri senza sede ' +
      'principale, o nessun registro).',
  })
  @ApiResponse({ status: 400, description: 'registroId non è un UUID' })
  @ApiResponse({ status: 404, description: 'registroId indicato inesistente' })
  async elencaGiacenzeIniziali(
    @Req() req: any,
    @Query() query?: RegistroIdQueryDto
  ): Promise<ElencoGiacenzeIniziali & { puoImpostare: boolean }> {
    const tenantId = requireRequestTenantId(req)
    const elenco = await this.giacenzeIniziali.elenca(tenantId, query?.registroId)
    const ruolo = await this.membership.ruoloEffettivo(req.user, tenantId)
    return { ...elenco, puoImpostare: RUOLI_PROGRESSIVO_INIZIALE.includes(ruolo) }
  }

  @Post('giacenze-iniziali')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Crea una giacenza iniziale',
    description:
      'Una sola apertura per registro, CER (con o senza asterisco), stato fisico e famiglia di ' +
      'unità (kg e t sono la stessa). Non è un movimento: nessun progressivo. Gli eventuali ' +
      'avvisi (carichi «Altro carico» dello stesso CER) non bloccano.',
  })
  @ApiResponse({ status: 201, description: '{ giacenza, avvisi[] }' })
  @ApiResponse({ status: 400, description: 'Dati non validi (CER, quantita, data, origini...)' })
  @ApiResponse({ status: 403, description: "Non amministratore nell'azienda selezionata" })
  @ApiResponse({ status: 404, description: 'registroId indicato inesistente' })
  @ApiResponse({ status: 409, description: 'Esiste già una giacenza iniziale equivalente' })
  async creaGiacenzaIniziale(
    @Body() dto: CreaGiacenzaInizialeDto,
    @Req() req: any,
    @Query() query?: RegistroIdQueryDto
  ): Promise<EsitoCreazioneGiacenzaIniziale> {
    const tenantId = requireRequestTenantId(req)
    await this.richiediAmministratoreGiacenze(req, tenantId)
    return this.giacenzeIniziali.crea(tenantId, req.user.id, dto, query?.registroId)
  }

  @Put('giacenze-iniziali/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Modifica una giacenza iniziale (sostituzione completa)',
    description:
      'Sostituisce tutti i campi tranne CER e registro. quantita, unità e dataRiferimento sono ' +
      'obbligatori; statoFisico, origini e note sono facoltativi ma se omessi vengono SVUOTATI. ' +
      "Non modificabile se esiste uno scarico dello stesso CER registrato dopo l'apertura.",
  })
  @ApiResponse({ status: 200, description: '{ giacenza }' })
  @ApiResponse({ status: 400, description: 'Dati non validi' })
  @ApiResponse({ status: 403, description: "Non amministratore nell'azienda selezionata" })
  @ApiResponse({ status: 404, description: 'Giacenza iniziale non trovata' })
  @ApiResponse({ status: 409, description: 'Già usata da uno scarico, o duplicata' })
  async modificaGiacenzaIniziale(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModificaGiacenzaInizialeDto,
    @Req() req: any
  ): Promise<{ giacenza: GiacenzaInizialeVista }> {
    const tenantId = requireRequestTenantId(req)
    await this.richiediAmministratoreGiacenze(req, tenantId)
    return this.giacenzeIniziali.modifica(tenantId, req.user.id, id, dto)
  }

  @Delete('giacenze-iniziali/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Elimina una giacenza iniziale (se non ancora usata da uno scarico)' })
  @ApiResponse({ status: 204, description: 'Eliminata' })
  @ApiResponse({ status: 403, description: "Non amministratore nell'azienda selezionata" })
  @ApiResponse({ status: 404, description: 'Giacenza iniziale non trovata' })
  @ApiResponse({ status: 409, description: 'Già usata da uno scarico' })
  async eliminaGiacenzaIniziale(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: any
  ): Promise<void> {
    const tenantId = requireRequestTenantId(req)
    await this.richiediAmministratoreGiacenze(req, tenantId)
    await this.giacenzeIniziali.elimina(tenantId, req.user.id, id)
  }

  /** R11: rettifica e annullamento spettano ai ruoli effettivi che possono registrare. */
  private async richiediRuoloRegistrazione(req: any, tenantId: string): Promise<void> {
    if (await this.haRuolo(req, tenantId, RUOLI_REGISTRAZIONE)) return
    throw new ForbiddenException({
      message: "Solo un amministratore o un operatore dell'azienda può correggere il registro.",
      error: 'REGISTRO_RISERVATO_OPERATORI',
    })
  }

  /** G9: la scrittura delle giacenze iniziali spetta all'amministratore EFFETTIVO dell'azienda selezionata. */
  private async richiediAmministratoreGiacenze(req: any, tenantId: string): Promise<void> {
    if (await this.haRuolo(req, tenantId, RUOLI_PROGRESSIVO_INIZIALE)) return
    throw new ForbiddenException({
      message: "Solo un amministratore dell'azienda può gestire le giacenze iniziali del registro.",
      error: 'REGISTRO_GIACENZA_INIZIALE_RISERVATA_AMMINISTRATORI',
    })
  }

  /** Un errore di dominio dei registri (registro non trovato, da indicare...) è un 400 col suo messaggio. */
  private async comeBadRequest<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof DomainError) throw new BadRequestException(err.message)
      throw err
    }
  }

  /** Vero se il ruolo dell'utente nell'azienda selezionata è fra quelli indicati. */
  private async haRuolo(
    req: any,
    tenantId: string,
    ammessi: readonly RuoloApplicativo[]
  ): Promise<boolean> {
    return ammessi.includes(await this.membership.ruoloEffettivo(req.user, tenantId))
  }
}
