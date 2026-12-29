import { applyDecorators } from '@nestjs/common'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator'

/** Come il tetto dell'elenco dei ritiri. */
const MASSIMO_RITIRI = 2000
const MASSIMO_GIRI = 500

/** Gli id si confrontano come testo con quelli del database, che sono minuscoli. */
const minuscolo = (v: unknown): unknown => (typeof v === 'string' ? v.toLowerCase() : v)

const Id = (message: string) =>
  applyDecorators(
    Transform(({ value }) => minuscolo(value)),
    IsUUID('all', { message })
  )

const ElencoId = (message: string) =>
  applyDecorators(
    Transform(({ value }) => (Array.isArray(value) ? value.map(minuscolo) : value)),
    IsArray({ message }),
    ArrayMaxSize(MASSIMO_RITIRI, { message }),
    IsUUID('all', { each: true, message })
  )

const Elenco = (massimo: number, message: string) =>
  applyDecorators(
    IsArray({ message }),
    ArrayMaxSize(massimo, { message }),
    ValidateNested({ each: true, message })
  )

class DataGiroDto {
  @ApiProperty({ example: '2026-12-20' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La data dei giri non è valida.' })
  @IsISO8601({ strict: true }, { message: 'La data dei giri non è valida.' })
  data!: string

  @ApiPropertyOptional({
    type: [String],
    description: 'Ritiri assegnati a mano che si possono ripianificare',
  })
  @IsOptional()
  @ElencoId('Ritiri sbloccati non validi.')
  sbloccati?: string[]
}

/** Corpo di `POST /giri/proposta`. */
export class PropostaGiriDto extends DataGiroDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @ElencoId('Autisti esclusi non validi.')
  autistiEsclusi?: string[]
}

class GiroDto {
  @ApiProperty()
  @Id('Automezzo non valido.')
  automezzoId!: string

  @ApiProperty({ nullable: true, type: String })
  @ValidateIf((o: GiroDto) => o.autistaId !== null)
  @Id('Autista non valido.')
  autistaId!: string | null
}

export class GiroDaValutareDto extends GiroDto {
  @ApiProperty({ type: [String], description: "Ritiri nell'ordine di passaggio" })
  @ElencoId('Ritiri del giro non validi.')
  ritiroIds!: string[]
}

/** Corpo di `POST /giri/valuta`. */
export class ValutaGiriDto extends PropostaGiriDto {
  @ApiProperty({ type: [GiroDaValutareDto] })
  @Type(() => GiroDaValutareDto)
  @Elenco(MASSIMO_GIRI, 'Giri non validi.')
  giri!: GiroDaValutareDto[]
}

export class RitiroVersionatoDto {
  @ApiProperty()
  @Id('Ritiro non valido.')
  ritiroId!: string

  @ApiProperty({ description: 'Come ricevuta in anteprima; 0 = ritiro con FIR, che non si tocca' })
  @IsInt({ message: 'Versione non valida.' })
  @Min(0, { message: 'Versione non valida.' })
  versione!: number
}

export class GiroDaConfermareDto extends GiroDto {
  @ApiProperty({ type: [RitiroVersionatoDto], description: "Tappe nell'ordine di passaggio" })
  @Type(() => RitiroVersionatoDto)
  @Elenco(MASSIMO_RITIRI, 'Tappe non valide.')
  tappe!: RitiroVersionatoDto[]
}

/** Corpo di `POST /giri/conferma`. */
export class ConfermaGiriDto extends DataGiroDto {
  @ApiProperty({ type: [GiroDaConfermareDto] })
  @Type(() => GiroDaConfermareDto)
  @Elenco(MASSIMO_GIRI, 'Giri non validi.')
  giri!: GiroDaConfermareDto[]

  @ApiProperty({ type: [RitiroVersionatoDto] })
  @Type(() => RitiroVersionatoDto)
  @Elenco(MASSIMO_RITIRI, 'Ritiri non assegnati non validi.')
  nonAssegnati!: RitiroVersionatoDto[]
}
