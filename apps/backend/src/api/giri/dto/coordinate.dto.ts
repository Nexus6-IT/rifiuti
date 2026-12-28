import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsNumber, IsOptional, Max, Min } from 'class-validator'
import {
  FILTRI_COORDINATE,
  type FiltroCoordinate,
} from '../../../application/giri/coordinate/coordinate.tipi'

const LATITUDINE = { message: 'La latitudine deve essere un numero fra -90 e 90.' }
const LONGITUDINE = { message: 'La longitudine deve essere un numero fra -180 e 180.' }

export class ElencoCoordinateQueryDto {
  @ApiPropertyOptional({ enum: FILTRI_COORDINATE, default: 'da-sistemare' })
  @IsOptional()
  @IsIn(FILTRI_COORDINATE, { message: 'Il filtro non è valido.' })
  filtro?: FiltroCoordinate
}

export class PuntoManualeDto {
  @ApiProperty({ example: 41.4621, minimum: -90, maximum: 90 })
  @IsNumber({}, LATITUDINE)
  @Min(-90, LATITUDINE)
  @Max(90, LATITUDINE)
  latitudine!: number

  @ApiProperty({ example: 15.5446, minimum: -180, maximum: 180 })
  @IsNumber({}, LONGITUDINE)
  @Min(-180, LONGITUDINE)
  @Max(180, LONGITUDINE)
  longitudine!: number
}
