import { IsBoolean, IsInt, IsUUID, Matches, Min, ValidateIf } from 'class-validator'

/** Anteprima dello sblocco: stessi dati dello sblocco, senza la conferma (non cambia nulla). */
export class AnteprimaSbloccoDto {
  @IsUUID()
  tenantId!: string

  /** Id della radice del rapporto chiuso (la prima versione). */
  @IsUUID()
  rapportoId!: string

  /** Versione del rapporto che l'operatore ha letto: se e' cambiata, 409. */
  @IsInt()
  @Min(1)
  versione!: number
}

/** Sblocco: la conferma esplicita la manda solo il secondo passaggio della pagina. */
export class SbloccaLottoDto extends AnteprimaSbloccoDto {
  @IsBoolean()
  conferma!: boolean
}

/** Inizio dell'obbligo RENTRI dell'azienda: giorno `YYYY-MM-DD`, oppure `null` per toglierlo. */
export class ObbligoRentriDto {
  @ValidateIf((_, v) => v !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  obbligoDal!: string | null
}
