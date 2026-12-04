import { IsOptional, IsString, IsUUID } from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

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

  @ApiPropertyOptional({ description: 'Id di correlazione per tracciare la richiesta nei log' })
  @IsOptional()
  @IsString()
  correlationId?: string
}
