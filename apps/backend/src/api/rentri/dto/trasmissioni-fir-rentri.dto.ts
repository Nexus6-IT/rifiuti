import { Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator'
import { ApiPropertyOptional } from '@nestjs/swagger'

/** Formato del numero di iscrizione dell'unita' locale (contratto: `^OP[0-9]{4}[A-Z0-9]{3}[0-9]{6}-[A-Z]{2}[0-9]{4}$`). */
const NUM_ISCR_SITO = /^OP[0-9]{4}[A-Z0-9]{3}[0-9]{6}-[A-Z]{2}[0-9]{4}$/

/** Cio' che la domanda su un invio che puo' fare doppio ha mostrato. */
export class SedeConfermataTrasmissioneDto {
  @IsString()
  @MaxLength(40)
  principale: string

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(200)
  tentativi: string[]

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(200)
  nonVerificate: string[]

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(1000)
  presenti: string[]
}

/** Corpo di `POST rentri/fir/:id/trasmissione` (FIR in viaggio, P12). */
export class TrasmettiFirPericolosoDto {
  @ApiPropertyOptional({
    description:
      "Numero di iscrizione dell'unita' locale del produttore: se presente, il primo trasportatore trasmette PER CONTO del produttore (il numero FIR deve essere vidimato al trasportatore).",
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(NUM_ISCR_SITO, {
    message:
      "Il numero di iscrizione dell'unità locale del produttore non è nel formato dell'ente.",
  })
  numIscrSitoProduttore?: string

  @ApiPropertyOptional({
    description:
      'Conferma di ritrasmettere un FIR gia trasmesso: la nuova trasmissione annulla e sostituisce la precedente.',
  })
  @IsOptional()
  @IsBoolean()
  sostituisci?: boolean

  @ApiPropertyOptional({
    description:
      'Conferma dopo il 409 TRASMISSIONE_SEDE_DA_CONFERMARE: si rimanda `details.conferma` come ricevuto.',
    type: () => SedeConfermataTrasmissioneDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SedeConfermataTrasmissioneDto)
  sedeConfermata?: SedeConfermataTrasmissioneDto

  /** Non ha piu' effetto: accettato perche' un client vecchio riceva di nuovo la domanda, non un 400. */
  @IsOptional()
  @IsBoolean()
  confermaSedePrincipale?: boolean
}

/** Query di `GET rentri/trasmissioni`: filtri dell'elenco «Trasmissioni pericolosi». */
export class ElencoTrasmissioniQueryDto {
  @ApiPropertyOptional({ description: 'Solo le trasmissioni di questo FIR.' })
  @IsOptional()
  @IsUUID('4')
  firId?: string

  @ApiPropertyOptional({ description: 'Numero del formulario (come indicato dall’ente).' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  numeroFir?: string

  @ApiPropertyOptional({ enum: ['ESTRATTA', 'TRASMESSA', 'ANNULLATA', 'ERRORE'] })
  @IsOptional()
  @IsIn(['ESTRATTA', 'TRASMESSA', 'ANNULLATA', 'ERRORE'], { message: 'Stato non riconosciuto.' })
  stato?: 'ESTRATTA' | 'TRASMESSA' | 'ANNULLATA' | 'ERRORE'

  @ApiPropertyOptional({ description: 'Create da questa data (ISO 8601, inclusa).' })
  @IsOptional()
  @IsISO8601()
  da?: string

  @ApiPropertyOptional({ description: 'Create fino a questa data (ISO 8601, esclusa).' })
  @IsOptional()
  @IsISO8601()
  a?: string

  @ApiPropertyOptional({ description: 'Pagina, da 1.', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsInt()
  @Min(1)
  pagina?: number

  @ApiPropertyOptional({ description: 'Righe per pagina (1-200).', default: 50 })
  @IsOptional()
  @Type(() => Number)
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsInt()
  @Min(1)
  @Max(200)
  perPagina?: number
}
