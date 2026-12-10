import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator'
import { ApiProperty } from '@nestjs/swagger'

/**
 * Corpo di `POST /rentri/fir/:id/conferma-legame`: la conferma ha valore legale e riesce solo se
 * numero proposto e versione sono quelli che l'utente aveva sullo schermo (altrimenti 409).
 */
export class ConfermaLegameRentriDto {
  @ApiProperty({ description: "Numero FIR proposto mostrato all'utente", maxLength: 50 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  numeroFirProposto!: string

  @ApiProperty({ description: "Versione del FIR vista dall'utente", minimum: 0 })
  @IsInt()
  @Min(0)
  versione!: number
}
