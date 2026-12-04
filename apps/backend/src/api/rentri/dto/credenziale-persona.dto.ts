import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator'

/**
 * Corpi delle rotte `/rentri/credenziali-persona`. Whitelist con `forbidNonWhitelisted`: un campo `pin`
 * (o qualunque altro non dichiarato qui) e' un 400, cosi' il PIN non entra MAI nel backend.
 */
const CODICE = /^[A-Za-z0-9]+$/

export class CollegaCredenzialePersonaDto {
  @ApiProperty({
    description: 'Utente dell’azienda (autista o operatore) a cui collegare la credenziale',
  })
  @IsUUID('all', { message: 'Persona non valida.' })
  utenteId!: string

  @ApiProperty({
    minLength: 9,
    maxLength: 9,
    description: 'Codice della credenziale (9 caratteri), letto sull’app RENTRI FIR Digitale',
  })
  @IsString({ message: 'Il codice della credenziale è obbligatorio.' })
  @Length(9, 9, { message: 'Il codice della credenziale deve essere di 9 caratteri.' })
  @Matches(CODICE, { message: 'Il codice della credenziale può contenere solo lettere e cifre.' })
  credentialsId!: string
}

export class SostituisciCredenzialePersonaDto {
  @ApiProperty({ minLength: 9, maxLength: 9 })
  @IsString({ message: 'Il codice della credenziale è obbligatorio.' })
  @Length(9, 9, { message: 'Il codice della credenziale deve essere di 9 caratteri.' })
  @Matches(CODICE, { message: 'Il codice della credenziale può contenere solo lettere e cifre.' })
  credentialsId!: string
}

export class RevocaCredenzialePersonaDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString({ message: 'Il motivo non è valido.' })
  @MaxLength(200, { message: 'Il motivo può avere al massimo 200 caratteri.' })
  motivo?: string
}
