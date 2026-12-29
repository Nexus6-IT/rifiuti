import { Type } from 'class-transformer'
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'
import { MOTIVO_MAX, trimTesto } from '../../fatturazione/dto/annulla.dto'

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

export class ArriviScartatiDto extends PaginazioneRicevuteDto {
  @IsOptional()
  @IsIn(['APERTI', 'RISOLTI'])
  vista: 'APERTI' | 'RISOLTI' = 'APERTI'
}

export class RisolviArrivoDto {
  @trimTesto()
  @IsString()
  @MinLength(1)
  @MaxLength(MOTIVO_MAX)
  // Postgres rifiuta il NUL: 400 invece di un 500.
  // eslint-disable-next-line no-control-regex
  @Matches(/^[^\u0000]*$/, { message: 'motivo non valido' })
  motivo: string
}

/** Nella query e non nel corpo: il multipart ammette solo il file. */
export class CaricamentoFattureDto {
  /** Archivia come vere anche le fatture che in archivio ci sono solo come prova. */
  @IsOptional()
  @IsIn(['true'])
  confermaProva?: 'true'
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
