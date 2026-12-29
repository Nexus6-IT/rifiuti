import { Type } from 'class-transformer'
import { IsIn, IsInt, IsISO8601, IsOptional, Matches, Max, MaxLength, Min } from 'class-validator'

const GIORNO = /^\d{4}-\d{2}-\d{2}$/

export class PaginazioneRicevuteDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  pagina: number = 1

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPagina: number = 25
}

/** Parametri di `GET /fatture-ricevute`. */
export class ElencoFattureRicevuteDto extends PaginazioneRicevuteDto {
  @IsOptional()
  @MaxLength(100)
  q?: string

  @IsOptional()
  @Matches(/^TD\d{2}$/)
  tipo?: string

  @IsOptional()
  @Matches(GIORNO)
  @IsISO8601({ strict: true })
  dal?: string

  @IsOptional()
  @Matches(GIORNO)
  @IsISO8601({ strict: true })
  al?: string

  @IsOptional()
  @IsIn(['PROVIDER', 'CARICAMENTO'])
  origine?: 'PROVIDER' | 'CARICAMENTO'

  /** Le fatture di prova del provider; assente: tutte. */
  @IsOptional()
  @IsIn(['ESCLUSE', 'SOLE'])
  prova?: 'ESCLUSE' | 'SOLE'
}
