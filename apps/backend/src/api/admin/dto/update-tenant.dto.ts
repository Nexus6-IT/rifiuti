import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Length,
  Matches,
  IsEnum,
  IsArray,
  IsIn,
  ValidateIf,
} from 'class-validator'
import { SubscriptionTier, SubscriptionStatus } from '@prisma/client'
import { FEATURE_KEYS } from '../../../application/admin/feature-catalog'
import { GiornoFineProva } from './fine-prova.decorator'

/**
 * UpdateTenantDto
 * Aggiornamento parziale di un tenant (solo SUPER_ADMIN).
 * Tutti i campi sono opzionali; la partitaIva NON è modificabile da qui
 * (identificativo univoco — gestione dedicata se mai necessaria).
 */
export class UpdateTenantDto {
  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Length(1, 255)
  ragioneSociale?: string

  @IsOptional()
  @IsString()
  @Length(11, 16)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  codiceFiscale?: string | null

  @IsOptional()
  @IsString()
  @Length(1, 255)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  pec?: string | null

  @IsOptional()
  @IsString()
  @Length(1, 20)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  telefono?: string | null

  @IsOptional()
  @IsString()
  @Length(1, 10)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  atecoCode?: string | null

  @IsOptional()
  @IsString()
  @Length(1, 9)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  reaNumber?: string | null

  @IsOptional()
  @IsInt()
  @Min(0)
  numeroAddetti?: number

  @IsOptional()
  @IsString()
  @Length(1, 25)
  legaleRappresentanteNome?: string

  @IsOptional()
  @IsString()
  @Length(1, 25)
  legaleRappresentanteCognome?: string

  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Length(1, 255)
  address?: string

  @IsOptional()
  @IsString()
  @Length(1, 10)
  /** `null` azzera il valore (campo svuotato in modifica); omesso lo lascia invariato. */
  civico?: string | null

  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Length(1, 100)
  city?: string

  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Length(2, 2, { message: 'province deve essere la sigla di 2 lettere' })
  province?: string

  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Matches(/^[0-9]{5}$/, { message: 'postalCode deve contenere 5 cifre' })
  postalCode?: string

  @ValidateIf((_, v) => v !== undefined) // obbligatorio: null NON ammesso
  @IsString()
  @Length(2, 2)
  country?: string

  @IsOptional()
  @IsEnum(SubscriptionTier)
  subscriptionTier?: SubscriptionTier

  @IsOptional()
  @IsEnum(SubscriptionStatus)
  subscriptionStatus?: SubscriptionStatus

  /** Ultimo giorno di prova (solo SUPER_ADMIN, solo in TRIAL); `null` la toglie. */
  @IsOptional()
  @GiornoFineProva()
  fineProva?: string | null

  @IsOptional()
  @IsInt()
  @Min(0)
  firLimitPerMonth?: number

  @IsOptional()
  @IsInt()
  @Min(0)
  userLimitTotal?: number

  /**
   * Quota di aziende figlie del gruppo (campo di piano, solo SUPER_ADMIN).
   * `null` rimuove la quota di gruppo: torna a valere `User.companyLimit` di
   * chi crea (spec §5). Se omesso resta invariata.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  aziendeLimit?: number | null

  /**
   * Override esplicito delle feature abilitate (array di chiavi del catalogo).
   * Ogni elemento deve appartenere a FEATURE_KEYS. Se omesso, le feature
   * restano invariate; per tornare a derivarle dal piano impostarlo a `null`
   * (gestito nel service).
   */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @IsIn(FEATURE_KEYS as unknown as string[], {
    each: true,
    message: `featureFlags ammette solo: ${FEATURE_KEYS.join(', ')}`,
  })
  featureFlags?: string[] | null
}
