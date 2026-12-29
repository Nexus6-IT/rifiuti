import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsNumber, IsOptional, Max, Min } from 'class-validator'
import {
  FILTRI_COORDINATE,
  LIMITI_ITALIA,
  type FiltroCoordinate,
} from '../../../application/giri/coordinate/coordinate.tipi'

const { lat: LAT, lon: LON } = LIMITI_ITALIA
const LATITUDINE = { message: 'La latitudine deve essere un numero fra 35,4 e 47,1 (Italia).' }
const LONGITUDINE = { message: 'La longitudine deve essere un numero fra 6,6 e 18,6 (Italia).' }

export class ElencoCoordinateQueryDto {
  @ApiPropertyOptional({ enum: FILTRI_COORDINATE, default: 'da-sistemare' })
  @IsOptional()
  @IsIn(FILTRI_COORDINATE, { message: 'Il filtro non è valido.' })
  filtro?: FiltroCoordinate
}

export class PuntoManualeDto {
  @ApiProperty({ example: 41.4621, minimum: LAT.min, maximum: LAT.max })
  @IsNumber({}, LATITUDINE)
  @Min(LAT.min, LATITUDINE)
  @Max(LAT.max, LATITUDINE)
  latitudine!: number

  @ApiProperty({ example: 15.5446, minimum: LON.min, maximum: LON.max })
  @IsNumber({}, LONGITUDINE)
  @Min(LON.min, LONGITUDINE)
  @Max(LON.max, LONGITUDINE)
  longitudine!: number
}
