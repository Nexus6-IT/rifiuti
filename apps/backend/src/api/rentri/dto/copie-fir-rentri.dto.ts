import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

/** Cio' che la domanda sulla quarta copia ha mostrato. */
export class SedeConfermataCopiaDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(200)
  nonVerificate: string[]

  @IsString()
  @MaxLength(40)
  principale: string
}

/** Corpo di `POST rentri/fir/:id/copia-digitale` (FIR in viaggio, P10): note facoltative per chi riceve la copia. */
export class RestituisciCopiaFirRentriDto {
  @ApiPropertyOptional({
    description: 'Note per produttore, trasportatori e intermediari (max 1000).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Le note possono essere lunghe al massimo 1000 caratteri.' })
  note?: string

  @ApiPropertyOptional({
    description:
      'Conferma dopo il 409 COPIA_SEDE_DA_CONFERMARE: si rimanda `details.conferma` come ricevuto.',
    type: () => SedeConfermataCopiaDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SedeConfermataCopiaDto)
  sedeConfermata?: SedeConfermataCopiaDto

  /** Conferma dopo il 409 COPIA_INVIO_PRECEDENTE_DA_CONFERMARE: `details.conferma.tentativo`. */
  @ApiPropertyOptional({
    description:
      'Conferma dopo il 409 COPIA_INVIO_PRECEDENTE_DA_CONFERMARE: vale solo per il tentativo indicato.',
  })
  @IsOptional()
  @IsUUID()
  tentativoConfermato?: string

  /** Non ha effetto: accettato perche' chi lo manda riceva la domanda, non un 400. */
  @IsOptional()
  @IsBoolean()
  confermaSedeNonVerificata?: boolean
}

/** Corpo di `POST rentri/fir/:id/copia-digitale/conferma`: il ruolo in cui l'azienda conferma la presa visione. */
export class ConfermaCopiaFirRentriDto {
  @ApiProperty({ enum: ['PRODUTTORE', 'TRASPORTATORE', 'INTERMEDIARIO'] })
  @IsIn(['PRODUTTORE', 'TRASPORTATORE', 'INTERMEDIARIO'], {
    message: 'Indica il ruolo: produttore, trasportatore o intermediario.',
  })
  ruolo: 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'
}
