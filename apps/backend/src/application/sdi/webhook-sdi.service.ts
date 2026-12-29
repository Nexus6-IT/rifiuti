// Ricezione dei webhook SDI (4.5c, piano §4.5). Chiamata dalla rotta pubblica `POST /sdi/webhook/:provider/:token`.
//
// Ordine (ogni passo esce subito, e NESSUNA risposta riporta dati dell'azienda: tutti i rifiuti sono generici):
//   1. token ben formato (altrimenti 404 senza toccare il database);
//   2. azienda dal token (client di sistema, un solo lookup) e provider della configurazione uguale a quello
//      dell'URL; azienda col modulo `sdi` (in modalita' `registra`: avviso e si passa). Il token di prima di
//      un cambio di provider o ambiente vale ancora, col provider, l'ambiente e il segreto di allora, ma
//      solo per le notifiche delle fatture gia' emesse (`token-webhook-precedenti.ts`). Una fattura ricevuta
//      li' non si scarica: se e' vera entra fra gli arrivi scartati, da caricare a mano;
//   3. nel contesto dell'azienda: firma, timestamp e interpretazione dell'adattatore (`interpretaWebhook`, a
//      tempo costante), col segreto della configurazione;
//   4. INSERT idempotente in `eventi_sdi_ricevuti`, unico per azienda, provider, ambiente e id evento (gli
//      id di prova e di produzione possono coincidere): un evento consegnato due volte (consegna «almeno
//      una volta») produce UN solo inserimento e due risposte 200.
// L'elaborazione (notifiche e stato) NON e' qui: la fa `SdiEventiJob`, cosi' la risposta al provider e' veloce.
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { modalitaModuli } from '../../core/interceptors/modulo-attivo.interceptor'
import { eProviderSdi } from '../../domain/fatturazione/sdi/codici'
import { nomePulito } from '../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { RegistroProviderSdi } from '../fatturazione/sdi/registro-provider-sdi'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import { ConfigurazioneSdiService } from './configurazione-sdi.service'
import {
  corpoDaFatturaRicevuta,
  corpoDaNotifica,
  eMemorizzabile,
  type CorpoEventoFatturaRicevuta,
  type CorpoEventoSdi,
} from './evento-sdi'
import {
  segnalaFatturaAlVecchioIndirizzo,
  segnalaScartoFatturaRicevuta,
} from './ricevute/segnala-scarto-fattura-ricevuta'
import {
  RisoluzioneTenantSdiService,
  type TenantSdiRisolto,
} from './risoluzione-tenant-sdi.service'

/** Token del webhook: 32 byte casuali in base64url (43 caratteri). */
export const FORMATO_TOKEN_WEBHOOK_SDI = /^[A-Za-z0-9_-]{43}$/

export type EsitoRicezioneWebhookSdi =
  | { tipo: 'RICEVUTO' }
  /** Token, provider o modulo non validi: la rotta risponde 404 generico. */
  | { tipo: 'NON_TROVATO' }
  /** Firma, timestamp o formato non validi: la rotta risponde 401 generico. */
  | { tipo: 'NON_AUTENTICO' }

@Injectable()
export class WebhookSdiService {
  private readonly logger = new Logger(WebhookSdiService.name)
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly risoluzione: RisoluzioneTenantSdiService,
    private readonly moduli: ModuliAttiviService,
    private readonly configurazione: ConfigurazioneSdiService,
    private readonly registro: RegistroProviderSdi,
    private readonly prisma: PrismaService
  ) {}

  async ricevi(
    providerUrl: string,
    token: string,
    intestazioni: Record<string, string>,
    corpoGrezzo: Buffer
  ): Promise<EsitoRicezioneWebhookSdi> {
    if (!FORMATO_TOKEN_WEBHOOK_SDI.test(token) || !eProviderSdi(providerUrl)) {
      return { tipo: 'NON_TROVATO' }
    }
    const tenant = await this.risoluzione.daToken(
      createHash('sha256').update(token, 'utf8').digest('hex')
    )
    if (!tenant || tenant.provider !== providerUrl) return { tipo: 'NON_TROVATO' }

    const attivi = await this.moduli.moduliAttivi(tenant.tenantId)
    if (!attivi.includes('sdi')) {
      if (modalitaModuli() !== 'registra') return { tipo: 'NON_TROVATO' }
      this.logger.warn(
        `Modulo non attivo (solo registrato): webhook SDI, azienda=${tenant.tenantId}, richiesti=sdi`
      )
    }

    let adattatore
    try {
      adattatore = this.registro.trova(tenant.provider)
    } catch {
      return { tipo: 'NON_TROVATO' }
    }
    const segreto = tenant.precedenteId
      ? await this.configurazione.leggiSegretoWebhookPrecedente(
          tenant.tenantId,
          tenant.precedenteId
        )
      : await this.configurazione.leggiSegretoWebhook(tenant.tenantId)
    // Senza segreto non c'e' nulla con cui verificare la firma: mai accettare alla cieca.
    if (segreto === null) return { tipo: 'NON_AUTENTICO' }

    const esito = adattatore.interpretaWebhook(intestazioni, corpoGrezzo, segreto, this.orologio())
    if (esito.tipo === 'NON_AUTENTICO') return { tipo: 'NON_AUTENTICO' }
    if (esito.tipo === 'IGNORATO') return { tipo: 'RICEVUTO' }

    const passivaAlVecchio = !!tenant.precedenteId && esito.tipo === 'FATTURA_RICEVUTA'
    if (passivaAlVecchio && tenant.ambiente === 'SANDBOX') {
      this.logger.warn(
        `Fattura di prova ricevuta a un indirizzo del webhook sostituito, non archiviata (azienda ${tenant.tenantId})`
      )
      segnalaFatturaAlVecchioIndirizzo(tenant.tenantId)
      return { tipo: 'RICEVUTO' }
    }

    // Id vuoto: non idempotente, si rifiuta.
    if (esito.idEvento.trim().length === 0) return { tipo: 'NON_AUTENTICO' }
    // L'ambiente fa parte della chiave: un id gia' visto in prova non deve nascondere un evento vero.
    const chiave = `${tenant.ambiente}:${esito.idEvento}`
    // Id troppo lungo o non salvabile: SHA-256 (il `slice` farebbe collidere due id diversi).
    const idEvento =
      chiave.length <= 100 && eMemorizzabile(chiave) ? chiave : improntaIdEvento(chiave)
    if (esito.tipo === 'FATTURA_RICEVUTA' && !eIdProviderValido(esito.fattura.idProvider)) {
      // Il file non si potra' mai scaricare, quindi ritentare non serve. L'id non si salva.
      const senzaId = {
        tipoEvento: 'FATTURA_RICEVUTA',
        nomeFile: nomePulito(esito.fattura.nomeFile),
        ambiente: tenant.ambiente,
        canale: 'WEBHOOK',
      }
      await this.registraScartata(
        tenant,
        improntaIdEvento(chiave),
        senzaId,
        'ID_PROVIDER_NON_VALIDO'
      )
      return { tipo: 'RICEVUTO' }
    }
    const daSalvare: CorpoEventoSdi | CorpoEventoFatturaRicevuta =
      esito.tipo === 'FATTURA_RICEVUTA'
        ? { ...corpoDaFatturaRicevuta(esito.fattura, tenant.ambiente), canale: 'WEBHOOK' as const }
        : corpoDaNotifica(esito.idProvider, esito.notifica, tenant.ambiente)
    if (passivaAlVecchio) {
      // Fattura vera del collegamento di prima: con quello di ora non si puo' scaricare.
      await this.registraScartata(tenant, idEvento, daSalvare, 'INDIRIZZO_SOSTITUITO')
      return { tipo: 'RICEVUTO' }
    }
    const corpo = JSON.stringify(daSalvare)
    const inseriti = await nelContestoTenant(
      tenant.tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti" (tenant_id, provider, id_evento_provider, corpo)
        VALUES (${tenant.tenantId}::uuid, ${tenant.provider}, ${idEvento},
                ${corpo}::jsonb)
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
    if (inseriti === 0) this.logger.debug(`Evento SDI gia' ricevuto (azienda ${tenant.tenantId})`)
    return { tipo: 'RICEVUTO' }
  }

  /**
   * Fattura che non si puo' scaricare: l'evento entra gia' chiuso, perche' compaia fra gli arrivi
   * scartati. Si segnala solo alla prima consegna.
   */
  private async registraScartata(
    { tenantId, provider }: TenantSdiRisolto,
    idEvento: string,
    daSalvare: object,
    motivo: 'ID_PROVIDER_NON_VALIDO' | 'INDIRIZZO_SOSTITUITO'
  ): Promise<void> {
    const corpo = JSON.stringify(daSalvare)
    const inseriti = await nelContestoTenant(
      tenantId,
      async () =>
        this.prisma.$executeRaw`
        INSERT INTO "eventi_sdi_ricevuti"
          (tenant_id, provider, id_evento_provider, corpo, elaborato_il, esito_elaborazione)
        VALUES (${tenantId}::uuid, ${provider}, ${idEvento}, ${corpo}::jsonb,
                ${this.orologio()}::timestamptz, ${`SCARTATA:${motivo}`})
        ON CONFLICT (tenant_id, provider, id_evento_provider) DO NOTHING`
    )
    if (inseriti > 0) segnalaScartoFatturaRicevuta(tenantId, motivo)
  }
}

const improntaIdEvento = (chiave: string): string =>
  `sha:${createHash('sha256').update(chiave, 'utf8').digest('hex')}`

const eIdProviderValido = (id: string): boolean => id.trim().length > 0 && eMemorizzabile(id)
