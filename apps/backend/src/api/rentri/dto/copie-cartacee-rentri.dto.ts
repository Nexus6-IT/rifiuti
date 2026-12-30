import { Type } from 'class-transformer'
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsUUID,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

/** Un soggetto della copia cartacea (`CopiaCartaceaSoggettoInfo`): chi la riceve dall'ente. */
export class SoggettoCopiaCartaceaDto {
  @ApiProperty({ description: 'Codice fiscale o partita IVA del soggetto.' })
  @IsString({ message: 'Il codice fiscale del soggetto è obbligatorio.' })
  @Length(5, 20, { message: 'Il codice fiscale deve avere da 5 a 20 caratteri.' })
  codiceFiscale!: string

  @ApiProperty()
  @IsString({ message: 'La denominazione del soggetto è obbligatoria.' })
  @Length(1, 1024, { message: 'La denominazione deve avere da 1 a 1024 caratteri.' })
  denominazione!: string

  @ApiPropertyOptional({ description: "Numero di iscrizione dell'unità locale." })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  numIscrSito?: string

  @ApiPropertyOptional({ description: 'ISO 3166-1 alpha-2; assente = IT.' })
  @IsOptional()
  @IsString()
  @Length(2, 2, { message: 'La nazione è un codice di 2 lettere.' })
  nazioneId?: string
}

/**
 * Campo `dati` (JSON) di `POST rentri/copie-cartacee`, multipart insieme al file `copia`: i dati minimi della copia
 * cartacea (numero del FIR, data di emissione, produttore, trasportatori).
 */
export class CaricaCopiaCartaceaDto {
  @ApiProperty({ description: 'Numero del FIR cartaceo, rilasciato alla vidimazione.' })
  @IsString({ message: 'Il numero del FIR è obbligatorio.' })
  @MaxLength(50)
  numeroFir!: string

  @ApiProperty({ description: 'Data di emissione del formulario (ISO 8601), non futura.' })
  @IsISO8601({}, { message: 'La data di emissione non è valida.' })
  dataEmissione!: string

  @ApiProperty({ type: SoggettoCopiaCartaceaDto })
  @ValidateNested()
  @Type(() => SoggettoCopiaCartaceaDto)
  produttore!: SoggettoCopiaCartaceaDto

  @ApiPropertyOptional({ type: [SoggettoCopiaCartaceaDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10, { message: 'Al massimo 10 trasportatori.' })
  @ValidateNested({ each: true })
  @Type(() => SoggettoCopiaCartaceaDto)
  trasportatori?: SoggettoCopiaCartaceaDto[]

  @ApiPropertyOptional({ type: [SoggettoCopiaCartaceaDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10, { message: 'Al massimo 10 intermediari.' })
  @ValidateNested({ each: true })
  @Type(() => SoggettoCopiaCartaceaDto)
  intermediari?: SoggettoCopiaCartaceaDto[]

  @ApiPropertyOptional({ description: 'Note (max 500 caratteri).' })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Le note possono essere lunghe al massimo 500 caratteri.' })
  note?: string
}

/** `details.conferma` del 409 sul possibile doppione. */
export class DoppioneConfermatoDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  nonVerificate!: string[]

  @IsString()
  @MaxLength(100)
  principale!: string

  /** Facoltativo solo per non rispondere 400 a chi non lo manda: senza, si ripete la domanda. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  invioInSospeso?: string
}

/** Le conferme esplicite dell'utente dopo un 409 che le chiedeva (possibile doppione o copia da riconoscere). */
export class ConfermaCaricamentoDto {
  @ApiPropertyOptional({
    description:
      'Conferma dopo il 409 COPIA_CARTACEA_POSSIBILE_DOPPIONE: si rimanda `details.conferma` come ricevuto.',
    type: () => DoppioneConfermatoDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DoppioneConfermatoDto)
  doppioneConfermato?: DoppioneConfermatoDto

  /** Non ha effetto: accettato perche' chi lo manda riceva la domanda, non un 400. */
  @IsOptional()
  @IsBoolean({ message: 'Il campo nuovoInvio è vero o falso.' })
  nuovoInvio?: boolean

  @ApiPropertyOptional({
    description: 'true = invia anche se per il FIR c’è già una copia registrata.',
  })
  @IsOptional()
  @IsBoolean({ message: 'Il campo ancheSeRegistrata è vero o falso.' })
  ancheSeRegistrata?: boolean

  @ApiPropertyOptional({
    description: 'Identificativo della copia presso l’ente riconosciuta come quella giusta.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200, { message: 'La copia indicata non è valida.' })
  copiaRiconosciuta?: string

  @ApiPropertyOptional({
    type: [String],
    description: 'Copie presso l’ente che non sono quella giusta.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100, { message: 'Al massimo 100 copie escluse.' })
  @IsString({ each: true })
  @Length(1, 200, { each: true, message: 'Una delle copie indicate non è valida.' })
  copieEscluse?: string[]
}

/** Campo `dati` di `POST rentri/copie-cartacee`: i dati della copia e, se serve, la conferma dell'utente. */
export class InviaCopiaCartaceaDto extends CaricaCopiaCartaceaDto {
  @ApiPropertyOptional({ type: ConfermaCaricamentoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConfermaCaricamentoDto)
  conferma?: ConfermaCaricamentoDto
}

/** Corpo di `POST rentri/copie-cartacee/differite/:id/carica`. */
export class CaricaScansioneDto {
  @ApiPropertyOptional({ type: ConfermaCaricamentoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConfermaCaricamentoDto)
  conferma?: ConfermaCaricamentoDto
}

/** Corpo di `POST rentri/copie-cartacee/:id/conferma`: conferma (predefinito) o respinge la copia. */
export class DecidiCopiaCartaceaDto {
  @ApiPropertyOptional({ description: 'true = respinge (annulla una conferma precedente).' })
  @IsOptional()
  @IsBoolean({ message: 'Il campo respingi è vero o falso.' })
  respingi?: boolean
}

/**
 * Campo `dati` (JSON) di `POST rentri/copie-cartacee/differite`: gli stessi dati del caricamento. Il FIR si ricava
 * dal numero (il FIR cartaceo della continuita' in corso che ha consumato quel numero vidimato); `firId` e'
 * facoltativo (nel multipart c'e' un solo campo di testo, quindi sta qui dentro) e, se c'e', deve portare lo stesso numero.
 */
export class SalvaCopiaDifferitaDto extends CaricaCopiaCartaceaDto {
  @ApiPropertyOptional({ description: 'FIR cartaceo emesso nella continuità in corso.' })
  @IsOptional()
  @IsUUID('4', { message: 'Il FIR non è valido.' })
  firId?: string
}
