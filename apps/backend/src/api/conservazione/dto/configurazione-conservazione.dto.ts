/**
 * DTO delle rotte `/conservazione/configurazione` (C4). Il DTO controlla forma e tipi; l'appartenenza
 * ai cataloghi (conservatore, ambiente, tipi, passi) e le regole di dominio (data di inizio, D3) sono
 * del servizio, che risponde 400 con `details.errori`.
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator'

export class ImpostaConfigurazioneConservazioneDto {
  @ApiProperty({ example: 'fake', description: 'Codice del conservatore (catalogo chiuso)' })
  @IsString()
  @MaxLength(20)
  conservatore: string

  @ApiProperty({ example: 'TEST', description: 'TEST o PRODUZIONE' })
  @IsString()
  @MaxLength(20)
  ambiente: string

  @ApiProperty({ description: 'Archivio del titolare presso il conservatore' })
  @IsString()
  @MaxLength(200)
  idArchivio: string

  @ApiPropertyOptional({
    type: Object,
    description:
      'Credenziali del conservatore, obbligatorie alla creazione. Omesse = invariate. Non vengono mai restituite.',
  })
  @IsOptional()
  @IsObject()
  credenziali?: Record<string, string>

  @ApiPropertyOptional({
    type: Object,
    description:
      'Tipo documento (REGISTRO, FIR, FATTURA) -> classe documentale presso il conservatore',
  })
  @IsOptional()
  @IsObject()
  classiDocumentali?: Record<string, string>

  @ApiPropertyOptional({ type: [String], example: ['REGISTRO'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tipiAttivi?: string[]

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  responsabileNome?: string | null

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  responsabileRuolo?: string | null

  @ApiPropertyOptional({
    type: Object,
    description:
      'Passo della checklist -> spuntato (true) o tolto (false). I passi non nominati restano.',
  })
  @IsOptional()
  @IsObject()
  onboarding?: Record<string, boolean>

  @ApiPropertyOptional({
    nullable: true,
    example: '2026-01-01',
    description:
      'Documenti prodotti da questa data in poi (AAAA-MM-GG), dall’inizio dell’anno in corso a oggi (fuso Europe/Rome, D3). null = rimossa: serve per attivare il versamento.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  dataInizio?: string | null

  @ApiProperty({ example: 0, description: '0 se la configurazione non esiste ancora' })
  @IsInt()
  @Min(0)
  versione: number
}

export class ImpostaVersamentoAttivoDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  attivo: boolean

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(0)
  versione: number
}
