import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator'

/** Corpo di `POST` e `PUT /pese/automezzi`. Le targhe le normalizza e valida il servizio. */
export class AutomezzoDto {
  @ApiProperty({ maxLength: 40 })
  @IsString({ message: 'Targa non valida.' })
  @MaxLength(40, { message: 'Targa non valida.' })
  targa!: string

  @ApiPropertyOptional({ nullable: true, maxLength: 40 })
  @IsOptional()
  @IsString({ message: 'Targa del rimorchio non valida.' })
  @MaxLength(40, { message: 'Targa del rimorchio non valida.' })
  targaRimorchio?: string | null

  @ApiPropertyOptional({ nullable: true, description: 'Trasportatore dell’azienda selezionata' })
  @IsOptional()
  @IsUUID('all', { message: 'Trasportatore non valido.' })
  trasportatoreId?: string | null

  @ApiPropertyOptional({ nullable: true, description: 'Portata in kg, maggiore di zero' })
  @IsOptional()
  @IsNumber({}, { message: 'Portata non valida.' })
  portataKg?: number | null

  @ApiPropertyOptional({ description: 'Mezzo abilitato ADR' })
  // Assente resta invariato; `null` esplicito è un errore (la colonna non lo ammette).
  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean({ message: 'Indicazione ADR non valida.' })
  adr?: boolean

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Le note possono avere al massimo 500 caratteri.' })
  note?: string | null

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  attivo?: boolean
}

export class ElencoAutomezziQueryDto {
  @ApiPropertyOptional({ description: 'Parte della targa' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  targa?: string
}
