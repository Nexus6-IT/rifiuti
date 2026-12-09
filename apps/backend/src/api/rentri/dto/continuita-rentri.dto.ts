import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional, IsString, MaxLength } from 'class-validator'

/** Corpo di `POST /rentri/continuita/attiva` e `/disattiva`. */
export class MotivoContinuitaDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description:
      "Motivo del cambio. All'attivazione e facoltativo solo se FORMULARI o CA_RENTRI risultano non " +
      'disponibili secondo WasteFlow; altrimenti e obbligatorio (es. comunicazione ufficiale di un ' +
      "disservizio dell'ente). Alla chiusura e facoltativo.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motivo?: string
}
