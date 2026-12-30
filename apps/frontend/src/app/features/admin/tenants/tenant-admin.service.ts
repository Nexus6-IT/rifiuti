import { Injectable, inject } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../../environments/environment'

/** Livello di abbonamento del tenant. Allineato al backend. */
export type SubscriptionTier = 'TRIAL' | 'PROFESSIONAL' | 'ENTERPRISE' | string

/** Chiavi delle feature attivabili per tenant. Allineate al catalogo backend. */
export type FeatureFlag =
  | 'fir'
  | 'cer'
  | 'anagrafiche'
  | 'mud'
  | 'giacenze'
  | 'registro'
  | 'contratti'
  | 'esg'
  | 'anomalie'
  | 'rentri'
  | 'reference_data'
  | 'pese'
  | 'ritiri'
  | 'comunicazioni'
  | 'campo'
  | 'sdi'
  | 'conservazione'

/** Stato dell'abbonamento del tenant. */
export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED' | 'EXPIRED' | string

/** Tenant come restituito dal backend (modello Prisma `Tenant`). */
export interface Tenant {
  id: string
  partitaIva: string
  ragioneSociale: string
  codiceFiscale?: string | null
  pec?: string | null
  telefono?: string | null
  atecoCode?: string | null
  reaNumber?: string | null
  address: string
  civico?: string | null
  city: string
  province: string
  postalCode: string
  country?: string | null
  subscriptionTier: SubscriptionTier
  subscriptionStatus: SubscriptionStatus
  firLimitPerMonth: number
  userLimitTotal: number
  /** Feature abilitate; `null` = derivate dal piano. */
  featureFlags?: FeatureFlag[] | string[] | null
  /** Moduli del piano tolti a questa azienda (solo SUPER_ADMIN li riceve). */
  featureTolte?: FeatureFlag[] | string[] | null
  /** Moduli effettivi = (piano + aggiunti) - tolti, calcolati dal backend (solo SUPER_ADMIN). */
  moduliEffettivi?: FeatureFlag[] | string[]
  /** Valorizzato per un'azienda figlia: i moduli arrivano dal contratto della madre. */
  parentTenantId?: string | null
  /**
   * Id dell'utente ADMIN che ha creato l'azienda in self-service.
   * Valorizzato per le aziende create da un tenant admin; assente per i tenant
   * "di appartenenza". Usato lato client per contare le aziende create
   * dall'admin corrente ai fini della quota.
   */
  ownerUserId?: string | null
  /** Solo SUPER_ADMIN: l'azienda e' di prova e puo' usare le letture simulate dell'agente di pesa. */
  peseSimulazioneAmmessa?: boolean
  /** Scadenza del contratto; in TRIAL e' la fine della prova. */
  subscriptionEnd?: string | null
  /** Abbonamento Stripe registrato: la scadenza la governa lui. */
  stripeSubscriptionId?: string | null
  createdAt: string
  _count?: {
    users: number
  }
}

/** Payload di creazione tenant. Allineato a `CreateTenantDto` del backend. */
export interface CreateTenantDto {
  partitaIva: string
  ragioneSociale: string
  address: string
  city: string
  province: string
  postalCode: string
  codiceFiscale?: string
  pec?: string
  telefono?: string
  atecoCode?: string
  /** Numero REA (1-9 caratteri); serve alla fattura elettronica e al MUD. */
  reaNumber?: string
  civico?: string
  country?: string
  subscriptionTier?: SubscriptionTier
  subscriptionStatus?: SubscriptionStatus
  /** Ultimo giorno di prova 'AAAA-MM-GG' (solo SUPER_ADMIN); `null` la toglie. */
  fineProva?: string | null
  firLimitPerMonth?: number
  userLimitTotal?: number
  /** Feature abilitate; ometterlo = il backend deriva dal piano. */
  featureFlags?: FeatureFlag[] | string[]
}

/** Payload di aggiornamento parziale (partitaIva non modificabile). */
export type UpdateTenantDto = Partial<
  Omit<
    CreateTenantDto,
    'partitaIva' | 'atecoCode' | 'reaNumber' | 'codiceFiscale' | 'pec' | 'telefono' | 'civico'
  >
> & {
  /** Facoltativi: `null` svuota il valore a database; omesso lo lascia invariato. */
  atecoCode?: string | null
  reaNumber?: string | null
  codiceFiscale?: string | null
  pec?: string | null
  telefono?: string | null
  civico?: string | null
}

/**
 * Client per l'amministrazione dei tenant (solo SUPER_ADMIN).
 * Consuma l'API NestJS `admin/tenants` (prefix globale /api/v1 già in apiUrl).
 */
@Injectable({ providedIn: 'root' })
export class TenantAdminService {
  private readonly http = inject(HttpClient)
  private readonly API_URL = `${environment.apiUrl}/admin/tenants`

  /** Elenco di tutti i tenant, con conteggio utenti. */
  list(): Observable<Tenant[]> {
    return this.http.get<Tenant[]>(this.API_URL)
  }

  /** Dettaglio di un tenant. */
  get(id: string): Observable<Tenant> {
    return this.http.get<Tenant>(`${this.API_URL}/${id}`)
  }

  /** Crea un nuovo tenant (409 se partitaIva duplicata). */
  create(dto: CreateTenantDto): Observable<Tenant> {
    return this.http.post<Tenant>(this.API_URL, dto)
  }

  /** Aggiorna parzialmente un tenant (partitaIva non modificabile). */
  update(id: string, dto: UpdateTenantDto): Observable<Tenant> {
    return this.http.put<Tenant>(`${this.API_URL}/${id}`, dto)
  }

  /** Sospende o riattiva un tenant. */
  setStatus(id: string, status: 'SUSPENDED' | 'ACTIVE'): Observable<Tenant> {
    return this.http.patch<Tenant>(`${this.API_URL}/${id}/status`, { status })
  }

  /** Ammette o toglie le pesate simulate dell'agente di pesa (solo SUPER_ADMIN, con audit). */
  setPeseSimulazione(id: string, ammessa: boolean): Observable<Tenant> {
    return this.http.patch<Tenant>(`${this.API_URL}/${id}/pese-simulazione`, { ammessa })
  }
}
