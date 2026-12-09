import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional, IsString, MaxLength } from 'class-validator'

/** Corpo di `POST /rentri/continuita/attiva` e `/disattiva`. */
export class MotivoContinuitaDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description:
      "Motivo del cambio. All'attivazione e obbligatorio se il RENTRI non risulta non disponibile " +
      "(es. comunicazione ufficiale di un disservizio dell'ente); alla chiusura e facoltativo.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motivo?: string
}
