import { ApiProperty } from '@nestjs/swagger'
import { IsString, IsUUID, MaxLength } from 'class-validator'

/**
 * Il `details.conferma` ricevuto con un 409 `*_REINVIO_DA_CONFERMARE`, rimandato com'e' nel campo
 * `reinvioConfermato`: il si' vale solo per quel tentativo e per quello che l'ente mostrava allora.
 */
export class ReinvioConfermatoDto {
  @ApiProperty({ description: 'Id del tentativo rimasto senza esito' })
  @IsUUID()
  tentativo: string

  @ApiProperty({ description: 'Impronta di quello che l’ente mostrava', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  pressoEnte: string
}
