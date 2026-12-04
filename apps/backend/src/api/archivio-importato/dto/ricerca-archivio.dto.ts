import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator'
import {
  TABELLE_ARCHIVIO,
  TabellaArchivio,
} from '../../../application/migrazione/pacchetto/record-archivio'

/** Filtri della ricerca nell'archivio di un anno precedente (sola lettura). */
export class RicercaArchivioDto {
  @ApiProperty({ enum: TABELLE_ARCHIVIO, description: 'Tabella del gestionale precedente' })
  @IsIn(TABELLE_ARCHIVIO as readonly string[])
  tabella!: TabellaArchivio

  @ApiPropertyOptional({ description: 'Data inizio (AAAA-MM-GG)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  da?: string

  @ApiPropertyOptional({ description: 'Data fine (AAAA-MM-GG)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  a?: string

  @ApiPropertyOptional({ description: 'Codice CER, anche senza spazi e parziale' })
  @IsOptional()
  @IsString()
  @MaxLength(12)
  cer?: string

  @ApiPropertyOptional({ description: 'Protocollo esatto' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  protocollo?: string

  @ApiPropertyOptional({ description: 'Parte del nome della controparte' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  controparte?: string

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pagina?: number

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  dimensione?: number
}
