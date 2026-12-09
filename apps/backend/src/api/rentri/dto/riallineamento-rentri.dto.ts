import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator'

/** Query di `GET /rentri/riallineamento`. */
export class ElencoRiallineamentoQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Periodo di continuità; se assente, il più recente.',
  })
  @IsOptional()
  @IsUUID()
  periodo?: string
}

/** Corpo di `POST /rentri/riallineamento/:id/non-dovuta`. */
export class NonDovutaDto {
  @ApiProperty({ maxLength: 500, description: 'Perché la voce non è dovuta (obbligatorio).' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  motivo!: string
}
