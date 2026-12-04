import { IsBoolean, IsInt, IsOptional, IsUUID, Matches, Min } from 'class-validator'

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

  /** Giorno `YYYY-MM-DD` da cui un movimento senza identificativo e' soggetto all'obbligo (default del server). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  obbligoDal?: string
}

/** Sblocco: la conferma esplicita la manda solo il secondo passaggio della pagina. */
export class SbloccaLottoDto extends AnteprimaSbloccoDto {
  @IsBoolean()
  conferma!: boolean
}
