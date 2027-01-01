import { Type } from 'class-transformer'
import { IsOptional, ValidateNested } from 'class-validator'
import { ApiPropertyOptional } from '@nestjs/swagger'
import { FirmaPartenzaFirRentriDto } from './firma-partenza-fir-rentri.dto'
import { ReinvioConfermatoDto } from './reinvio-confermato.dto'

/** Corpo (facoltativo) di `POST rentri/fir/:id/trasbordo-parziale/:figlioId/riprendi`. */
export class RiprendiTrasbordoParzialeDto extends FirmaPartenzaFirRentriDto {
  @ApiPropertyOptional({
    type: ReinvioConfermatoDto,
    description:
      'Solo dopo un 409 TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE: il suo details.conferma.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReinvioConfermatoDto)
  reinvioConfermato?: ReinvioConfermatoDto
}
