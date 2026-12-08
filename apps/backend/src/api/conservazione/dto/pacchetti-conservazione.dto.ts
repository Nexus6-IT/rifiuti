/**
 * DTO delle rotte `/conservazione/pacchetti` e `/conservazione/riepilogo` (C7, §4.8).
 * I tipi di risposta (`PacchettoRiga`, `PacchettoDettaglio`, `RiepilogoConservazione`, ...) stanno nel
 * servizio di lettura e sono il contratto per il frontend. Nessuna risposta contiene byte di documenti.
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator'
import {
  AMBIENTI_CONSERVAZIONE,
  STATI_PACCHETTO,
  TIPI_DOCUMENTO_CONSERVAZIONE,
} from '../../../domain/conservazione/codici'
import { PaginaQueryDto } from '../../fatturazione/dto/lista-elaborazioni.dto'

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/

export class PacchettoParamDto {
  @ApiProperty()
  @IsUUID()
  id: string
}

export class ListaPacchettiQueryDto extends PaginaQueryDto {
  @ApiPropertyOptional({ enum: TIPI_DOCUMENTO_CONSERVAZIONE as unknown as string[] })
  @IsOptional()
  @IsIn(TIPI_DOCUMENTO_CONSERVAZIONE as unknown as string[])
  tipo?: (typeof TIPI_DOCUMENTO_CONSERVAZIONE)[number]

  @ApiPropertyOptional({ enum: STATI_PACCHETTO as unknown as string[] })
  @IsOptional()
  @IsIn(STATI_PACCHETTO as unknown as string[])
  stato?: (typeof STATI_PACCHETTO)[number]

  @ApiPropertyOptional({ enum: AMBIENTI_CONSERVAZIONE as unknown as string[] })
  @IsOptional()
  @IsIn(AMBIENTI_CONSERVAZIONE as unknown as string[])
  ambiente?: (typeof AMBIENTI_CONSERVAZIONE)[number]

  @ApiPropertyOptional({ example: '2026-01-01', description: 'Periodo del pacchetto: fine >= da' })
  @IsOptional()
  @Matches(DATA_ISO, { message: 'da: data nel formato AAAA-MM-GG.' })
  da?: string

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Periodo del pacchetto: inizio <= a' })
  @IsOptional()
  @Matches(DATA_ISO, { message: 'a: data nel formato AAAA-MM-GG.' })
  a?: string
}

export class AnnullaPacchettoDto {
  @ApiProperty({
    enum: ['MANUALE', 'SORGENTE_ALTERATA'],
    description:
      'MANUALE da DA_VERSARE; SORGENTE_ALTERATA da RIFIUTATO o ERRORE_VERSAMENTO (solo se il controllo delle impronte conferma la sorgente alterata, altrimenti 409 SORGENTE_INTEGRA). Gli altri motivi sono automatici',
  })
  @IsIn(['MANUALE', 'SORGENTE_ALTERATA'])
  motivo: 'MANUALE' | 'SORGENTE_ALTERATA'

  @ApiPropertyOptional({ maxLength: 400, description: 'Nota libera, senza dati personali' })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  nota?: string
}
