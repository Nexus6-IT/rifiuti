import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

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
      'Invia anche se l’ente non permette di leggere le copie di un’altra unità locale (dopo il 409 COPIA_SEDE_DA_CONFERMARE).',
  })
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
