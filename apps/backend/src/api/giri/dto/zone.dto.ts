import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator'

/** Corpo di `POST /giri/zone`. Le regole di sostanza stanno nel servizio. */
export class ZonaDto {
  @ApiProperty({ maxLength: 100 })
  @IsString({ message: 'Indica il nome della zona.' })
  nome!: string

  @ApiProperty({ type: [Number], description: '1 = lunedì … 7 = domenica' })
  @IsArray({ message: 'Giorni non validi.' })
  @IsInt({ each: true, message: 'Giorni non validi.' })
  @ArrayMaxSize(7, { message: 'Giorni non validi.' })
  giorni!: number[]

  @ApiProperty({ type: [String] })
  @IsArray({ message: 'Comuni non validi.' })
  @IsString({ each: true, message: 'Comuni non validi.' })
  @ArrayMaxSize(1000, { message: 'Troppi comuni in una zona.' })
  codiciIstat!: string[]

  @ApiProperty({ type: [String] })
  @IsArray({ message: 'Automezzi non validi.' })
  @IsUUID('all', { each: true, message: 'Automezzi non validi.' })
  @ArrayMaxSize(500, { message: 'Automezzi non validi.' })
  automezziIds!: string[]
}

export class ModificaZonaDto extends ZonaDto {
  @ApiProperty()
  @IsInt({ message: 'Versione non valida.' })
  @Min(1, { message: 'Versione non valida.' })
  @Max(2_147_483_647, { message: 'Versione non valida.' }) // colonna INTEGER
  versione!: number
}

export class DepositoDto {
  @ApiProperty({ nullable: true, description: 'null = sede principale' })
  @ValidateIf((o: DepositoDto) => o.sedeId !== null)
  @IsUUID('all', { message: 'Sede non valida.' })
  sedeId!: string | null
}

export class CercaComuniQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Scrivi almeno 2 caratteri del comune.' })
  @Length(2, 100, { message: 'Scrivi da 2 a 100 caratteri del comune.' })
  q!: string
}
