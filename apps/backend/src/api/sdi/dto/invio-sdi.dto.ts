/**
 * Corpo di `POST /documenti-fattura/invio-sdi` (4.5b). Il DTO controlla forma e tipi; il tetto di 500
 * documenti e la validita' degli id sono del servizio (400 `TROPPI_DOCUMENTI`, `IDENTIFICATIVO_NON_VALIDO`).
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator'

export class InvioSdiDto {
  @ApiProperty({ type: [String], description: 'Documenti da inviare (al massimo 500)' })
  @IsArray()
  @ArrayMaxSize(501)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  ids: string[]

  @ApiPropertyOptional({
    description:
      'true = rinvio di un documento emesso dall`invio SDI e poi scartato o in errore. Non vale per un documento emesso fuori SDI (XML scaricato, segnato come emesso, esportato): quello si salta sempre con EMESSO_FUORI_SDI',
  })
  @IsOptional()
  @IsBoolean()
  confermaGiaEmesso?: boolean

  @ApiPropertyOptional({
    description:
      'true = l`azienda e` in SANDBOX e l`utente accetta che i documenti diventino emessi senza arrivare allo SDI. Senza: 409 AMBIENTE_SANDBOX',
  })
  @IsOptional()
  @IsBoolean()
  confermaSandbox?: boolean
}
