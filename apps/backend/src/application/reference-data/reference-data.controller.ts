import { Controller, Get, Post, Query, UseGuards, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { ReferenceDataService } from './reference-data.service'
import { ReferenceDataSeederService, ReferenceDataset } from './reference-data-seeder.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'

/**
 * Reference Data Controller — stato e consultazione delle tabelle condivise
 * (ISTAT/ATECO) e ripopolamento dalle sorgenti.
 *
 * RISERVATO AL SUPER_ADMIN (decisione del committente, 2026-07-28). Prima
 * bastava essere autenticati per leggere stato e ricerche: era la pagina di
 * manutenzione di dati di piattaforma, esposta a chiunque avesse un account.
 * Il vincolo sta QUI, non solo nel menu o nel guard di rotta del frontend, che
 * evitano soltanto di mostrare una pagina inutilizzabile.
 *
 * Nessun'altra schermata consuma questi endpoint (verificato prima di
 * restringerli): le ricerche di comuni/ATECO dei form usano altre vie.
 */
@ApiTags('reference-data')
@Controller('reference-data')
@RichiedeModulo('reference_data')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
@ApiBearerAuth()
export class ReferenceDataController {
  constructor(
    private readonly referenceData: ReferenceDataService,
    private readonly seeder: ReferenceDataSeederService
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Conteggi dei dataset di riferimento (stato popolamento)' })
  async status() {
    return this.referenceData.counts()
  }

  @Get('comuni')
  @ApiOperation({ summary: 'Ricerca comuni per nome' })
  @ApiQuery({ name: 'q', required: true })
  async searchComuni(@Query('q') q: string) {
    return this.referenceData.searchComuni(q)
  }

  @Get('ateco')
  @ApiOperation({ summary: 'Ricerca codici ATECO' })
  @ApiQuery({ name: 'q', required: true })
  async searchAteco(@Query('q') q: string) {
    return this.referenceData.searchAteco(q)
  }

  @Get('nazioni')
  @ApiOperation({ summary: 'Ricerca nazioni per nome o codice ISO' })
  @ApiQuery({ name: 'q', required: true })
  async searchNazioni(@Query('q') q: string) {
    return this.referenceData.searchNazioni(q)
  }

  @Post('reseed')
  @HttpCode(HttpStatus.ACCEPTED)
  // Nessun @Roles qui: vale quello del controller (SUPER_ADMIN). Prima
  // ammetteva anche ADMIN, ora piu' restrittivo come il resto della pagina.
  @ApiOperation({
    summary: 'Ripopola i dati di riferimento dalle sorgenti (SUPER_ADMIN)',
    description:
      'Avvia il reseed di tutti i dataset o di uno solo (?dataset=ateco|nazioni|province|comuni|cer|coordinateComuni).',
  })
  @ApiQuery({ name: 'dataset', required: false })
  async reseed(@Query('dataset') dataset?: ReferenceDataset) {
    // Best-effort in background; ritorna subito.
    this.seeder.reseedAll(dataset).catch(() => undefined)
    return { accepted: true, dataset: dataset || 'all' }
  }
}
