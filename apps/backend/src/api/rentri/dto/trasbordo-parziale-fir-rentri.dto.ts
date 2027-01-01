import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator'
import { Type } from 'class-transformer'
import { ReinvioConfermatoDto } from './reinvio-confermato.dto'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

/**
 * Corpo di `POST rentri/fir/:id/trasbordo-parziale` (FIR in viaggio, P7). Il soggetto che invia NON si riceve: e'
 * sempre l'azienda selezionata, che deve essere un trasportatore del FIR d'origine. Il trasportatore che prende in
 * carico la parte trasbordata si indica con l'id dell'anagrafica (snapshot letto dal backend). I dati di quantita'
 * e trasporto del FIGLIO sono facoltativi: con tutti il figlio nasce pronto per la firma, altrimenti li invia l'utente
 * dai dialog di quantita' e trasporto, come per ogni FIR.
 */
export class TrasbordoParzialeFirRentriDto {
  @ApiProperty({
    description: 'Id del trasportatore che prende in carico la parte, dall’anagrafica.',
  })
  @IsUUID('all', { message: 'Indica il trasportatore che prende in carico la parte trasbordata.' })
  trasportatoreId: string

  @ApiProperty({
    example: 400,
    description:
      'Quantità che passa al formulario figlio, nell’unità del FIR d’origine (al massimo 2 decimali).',
  })
  @IsNumber(
    { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false },
    { message: 'La quantità trasbordata deve essere un numero con al massimo 2 decimali.' }
  )
  @IsPositive({ message: 'La quantità trasbordata deve essere maggiore di zero.' })
  quantitaTrasbordata: number

  @ApiProperty({ maxLength: 1000, example: 'Guasto al mezzo' })
  @IsString({ message: 'Indica la causale del trasbordo.' })
  @IsNotEmpty({ message: 'Indica la causale del trasbordo.' })
  @MaxLength(1000, { message: 'La causale può avere al massimo 1000 caratteri.' })
  causale: string

  @ApiPropertyOptional({ description: 'Il rifiuto del figlio viaggia alla rinfusa.' })
  @IsOptional()
  @IsBoolean()
  rinfusa?: boolean

  @ApiPropertyOptional({ description: 'Numero di colli del figlio (se non alla rinfusa).' })
  @IsOptional()
  @IsInt({ message: 'Il numero di colli deve essere un intero.' })
  @Min(1, { message: 'Il numero di colli deve essere almeno 1.' })
  @Max(99999, { message: 'Il numero di colli è troppo grande.' })
  numeroColli?: number

  @ApiPropertyOptional({ description: 'Quantità verificata in partenza.' })
  @IsOptional()
  @IsBoolean()
  verificatoInPartenza?: boolean

  @ApiPropertyOptional({ maxLength: 10 })
  @IsOptional()
  @IsString()
  @MaxLength(10, { message: 'La targa dell’automezzo può avere al massimo 10 caratteri.' })
  targaAutomezzo?: string

  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'Il nome del conducente può avere al massimo 50 caratteri.' })
  conducenteNome?: string

  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50, { message: 'Il cognome del conducente può avere al massimo 50 caratteri.' })
  conducenteCognome?: string

  @ApiPropertyOptional({ maxLength: 10 })
  @IsOptional()
  @IsString()
  @MaxLength(10, { message: 'La targa del rimorchio può avere al massimo 10 caratteri.' })
  targaRimorchio?: string

  @ApiPropertyOptional({ maxLength: 250 })
  @IsOptional()
  @IsString()
  @MaxLength(250, { message: 'Il percorso può avere al massimo 250 caratteri.' })
  percorso?: string

  @ApiPropertyOptional({ description: 'Id di correlazione per tracciare la richiesta nei log' })
  @IsOptional()
  @IsString()
  correlationId?: string

  @ApiPropertyOptional({
    type: ReinvioConfermatoDto,
    description:
      'Solo dopo un 409 TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE: il suo details.conferma.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReinvioConfermatoDto)
  reinvioConfermato?: ReinvioConfermatoDto
}
