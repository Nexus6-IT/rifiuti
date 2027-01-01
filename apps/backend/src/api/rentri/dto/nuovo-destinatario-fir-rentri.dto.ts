import { Type } from 'class-transformer'
import { IsOptional, IsString, IsUUID, ValidateNested } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { ReinvioConfermatoDto } from './reinvio-confermato.dto'

/**
 * Corpo di `POST rentri/fir/:id/destinatario-successivo` (FIR in viaggio, P8). Il soggetto che invia NON si riceve:
 * e' sempre l'azienda selezionata, che deve essere il produttore o un trasportatore del FIR. Il NUOVO destinatario
 * si indica con l'id dell'anagrafica (dati e indirizzo letti dal backend), non con dati liberi.
 */
export class NuovoDestinatarioFirRentriDto {
  @ApiProperty({ description: 'Id del NUOVO destinatario nel registro dell’azienda.' })
  @IsUUID('all', { message: 'Indica il nuovo destinatario.' })
  destinatarioId: string

  @ApiPropertyOptional({
    description: 'Sede del destinatario, se diversa da quella predefinita del registro.',
  })
  @IsOptional()
  @IsUUID('all', { message: 'La sede del destinatario non è valida.' })
  sedeId?: string

  @ApiPropertyOptional({
    type: ReinvioConfermatoDto,
    description:
      'Solo dopo un 409 NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE: il suo details.conferma.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReinvioConfermatoDto)
  reinvioConfermato?: ReinvioConfermatoDto

  @ApiPropertyOptional({ description: 'Id di correlazione per tracciare la richiesta nei log' })
  @IsOptional()
  @IsString()
  correlationId?: string
}
