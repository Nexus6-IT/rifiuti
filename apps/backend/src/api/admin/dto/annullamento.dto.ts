import { IsBoolean, IsString, IsUUID, MaxLength, MinLength } from 'class-validator'

/** Anteprima dell'annullamento: azienda e motivo, senza la conferma (non cambia nulla). */
export class AnteprimaAnnullamentoDto {
  @IsUUID()
  tenantId!: string

  /** Perche' si annulla (finisce nella traccia): da 10 a 500 caratteri. */
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  motivo!: string
}

/** Annullamento: la conferma esplicita la manda solo il secondo passaggio della pagina. */
export class AnnullaLottoDto extends AnteprimaAnnullamentoDto {
  @IsBoolean()
  conferma!: boolean
}
