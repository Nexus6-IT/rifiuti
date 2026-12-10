import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { RichiedeModulo, SenzaModulo } from '../../core/decorators/richiede-modulo.decorator'
import { SERVIZI_RENTRI, type ServizioRentri } from '../../domain/rentri/continuita/codici'
import {
  DichiaraDisservizioUseCase,
  type StatoDichiarabile,
} from '../../application/rentri/stato-ente/dichiara-disservizio.use-case'
import {
  StatoEnteRentriService,
  type StatoEnteVista,
  type TransizioneStoricoVista,
} from '../../application/rentri/stato-ente/stato-ente-rentri.service'

export class DichiarazioneDisservizioDto {
  @ApiProperty({
    enum: ['NON_DISPONIBILE', 'REVOCA'],
    description: 'REVOCA non afferma che l’ente funzioni: torna alla valutazione automatica.',
  })
  @IsIn(['NON_DISPONIBILE', 'REVOCA'])
  stato!: StatoDichiarabile

  @ApiProperty({ enum: SERVIZI_RENTRI, isArray: true, required: false })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(SERVIZI_RENTRI as readonly string[], { each: true })
  servizi?: ServizioRentri[]

  @ApiProperty({ minLength: 10, maxLength: 500, description: 'Il perche’ (obbligatorio)' })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  motivo!: string
}

export class StoricoQueryDto {
  @ApiProperty({ enum: SERVIZI_RENTRI, required: false })
  @IsOptional()
  @IsIn(SERVIZI_RENTRI as readonly string[])
  servizio?: ServizioRentri

  @ApiProperty({ required: false, minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limite?: number
}

export interface RispostaDichiarazione {
  servizi: Array<{
    servizio: ServizioRentri
    esito: 'TRANSIZIONE' | 'GIA_IN_STATO'
  }>
}

/**
 * Stato dell'ente per servizio (K5). La lettura serve a chiunque abbia il modulo `rentri` (banner e
 * pagina), e non fa mai una chiamata all'ente: legge lo stato gia' raccolto. La dichiarazione di
 * disservizio e' di piattaforma e solo del SUPER_ADMIN (Q1).
 */
@ApiTags('rentri')
@ApiBearerAuth()
@Controller('rentri/stato-ente')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RentriStatoEnteController {
  constructor(
    private readonly stato: StatoEnteRentriService,
    private readonly dichiara: DichiaraDisservizioUseCase
  ) {}

  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: "Stato dell'ente RENTRI per servizio (dato gia' raccolto)" })
  @ApiResponse({ status: 200, description: 'Stato per servizio e continuita consigliata' })
  leggi(): Promise<StatoEnteVista> {
    return this.stato.leggi()
  }

  @Get('storico')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({
    summary: "Ultime transizioni dello stato dell'ente (dati globali, nessuna azienda)",
  })
  @ApiResponse({ status: 200, description: 'Transizioni, piu recenti per prime' })
  storico(@Query() q: StoricoQueryDto): Promise<TransizioneStoricoVista[]> {
    return this.stato.storico({ servizio: q.servizio, limite: q.limite })
  }

  @Post('dichiarazione')
  @HttpCode(HttpStatus.OK)
  @Roles('SUPER_ADMIN')
  @SenzaModulo('dichiarazione di piattaforma del SUPER_ADMIN, non di una singola azienda')
  @ApiOperation({ summary: "Dichiara il disservizio (o il ritorno alla normalita') dell'ente" })
  @ApiResponse({ status: 200, description: 'Servizi dichiarati' })
  @ApiResponse({ status: 403, description: 'Solo SUPER_ADMIN' })
  @ApiResponse({ status: 409, description: 'Valutazione in corso' })
  async dichiarazione(
    @Body() dto: DichiarazioneDisservizioDto,
    @Req() req: { user: { id: string } }
  ): Promise<RispostaDichiarazione> {
    const esiti = await this.dichiara.execute({
      servizi: dto.servizi,
      stato: dto.stato,
      motivo: dto.motivo,
      utenteId: req.user.id,
    })
    return {
      servizi: esiti.map(e => ({ servizio: e.servizio, esito: e.esito })),
    }
  }
}
