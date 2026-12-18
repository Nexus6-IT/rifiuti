import { Injectable, Logger } from '@nestjs/common'
import { ModuliAttiviService } from '../../admin/moduli-attivi.service'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../billing/contratto-gruppo.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { escludiPiattaforma } from '../../../core/context/azienda-piattaforma'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'
import { serviziCheProponganoContinuita } from '../../../domain/rentri/continuita/codici'
import { avvisiEmailRentriAttivi } from './avvisi-email-attivi'
import { AvvisiEmailStatoEnteService } from './avvisi-email-stato-ente.service'
import type { EsitoEmailAvviso } from './avvisi-email-stato-ente.service'
import { EFFETTI, ETICHETTE } from './etichette-servizi-ente'
import type { EventoStatoEnte } from './eventi-stato-ente.repository'

export const TIPO_ENTITA_EVENTO_STATO_ENTE = 'RentriStatoEnteEvento'
export const TIPO_ENTITA_PERIODO_CONTINUITA = 'RentriContinuitaPeriodo'
export const TITOLO_AVVISO_ENTE_NON_DISPONIBILE = 'Servizio RENTRI non disponibile'
export const TITOLO_PROMEMORIA_CONTINUITA = 'Continuità RENTRI ancora attiva'
/** Promemoria a continuita' accesa con l'ente operativo da cosi' tanto (§3.5). */
export const SOGLIA_PROMEMORIA_CONTINUITA_MS = 24 * 3_600_000

/** «09/12 alle 10:30», fuso di Roma: un avviso puo' arrivare un altro giorno (ripetuto o riconciliato). */
const QUANDO_ROMA = {
  format(data: Date): string {
    const f = (opzioni: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', ...opzioni }).format(data)
    return `${f({ day: '2-digit', month: '2-digit' })} alle ${f({ hour: '2-digit', minute: '2-digit' })}`
  },
}

export interface EsitoAvvisi {
  aziende: number
  avvisiCreati: number
}

/**
 * Avvisi in-app agli ADMIN (K5). Come `SondaSdiService`: gli avvisi si creano nel contesto
 * dell'azienda e sono IDEMPOTENTI, quindi si puo' ripetere la chiamata dopo un errore:
 * - alla transizione a NON_DISPONIBILE di un servizio: una volta per evento e per utente
 *   (`related_entity_type = RentriStatoEnteEvento`, id = evento);
 * - promemoria a 24 h: una volta al giorno per periodo di continuita' (`RentriContinuitaPeriodo`).
 * Il testo non riporta mai dati di altre aziende (l'evento e' globale, senza id di azienda).
 */
@Injectable()
export class AvvisiStatoEnteService {
  private readonly logger = new Logger(AvvisiStatoEnteService.name)

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly prisma: PrismaService,
    private readonly moduli: ModuliAttiviService,
    private readonly avvisiEmail: AvvisiEmailStatoEnteService
  ) {}

  /** Avvisa gli ADMIN delle aziende col modulo `rentri`. Se un'azienda fallisce, le altre proseguono e alla fine si solleva. */
  async avvisaNonDisponibile(evento: EventoStatoEnte): Promise<EsitoAvvisi> {
    if (evento.statoA !== 'NON_DISPONIBILE') return { aziende: 0, avvisiCreati: 0 }

    const candidati = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }),
      select: { id: true },
    })
    const conModulo = await this.moduli.tenantConModulo(
      candidati.map(t => t.id),
      'rentri'
    )
    const testo = this.testoNonDisponibile(evento)

    // Percorso veloce (il controllo si ripete ad ogni giro finche' l'evento e' recente): quali aziende
    // hanno ancora un ADMIN senza l'avviso di QUESTO evento. Due query per tutte le aziende.
    const admin = await this.sistema.user.findMany({
      where: {
        tenantId: { in: [...conModulo] },
        role: { in: ['ADMIN', 'SUPER_ADMIN'] },
        disabilitatoIl: null,
      },
      select: { id: true, tenantId: true },
    })
    const gia = await this.sistema.notification.findMany({
      where: {
        type: 'RENTRI_ENTE_NON_DISPONIBILE',
        relatedEntityType: TIPO_ENTITA_EVENTO_STATO_ENTE,
        relatedEntityId: evento.id,
        title: TITOLO_AVVISO_ENTE_NON_DISPONIBILE,
        userId: { in: admin.map(u => u.id) },
      },
      select: { userId: true },
    })
    const avvisati = new Set(gia.map(n => n.userId))
    const daFare = new Set(admin.filter(u => !avvisati.has(u.id)).map(u => u.tenantId))

    const totale: EsitoAvvisi = { aziende: 0, avvisiCreati: 0 }
    let errori = 0
    for (const { id: tenantId } of candidati) {
      if (!daFare.has(tenantId)) continue
      totale.aziende++
      try {
        totale.avvisiCreati += await this.creaPerAdmin(tenantId, {
          tipoEntita: TIPO_ENTITA_EVENTO_STATO_ENTE,
          entitaId: evento.id,
          titolo: TITOLO_AVVISO_ENTE_NON_DISPONIBILE,
          messaggio: testo,
          dopo: null,
          gravita: 'WARNING',
        })
      } catch (errore: unknown) {
        errori++
        this.logger.error(
          `Avviso ente non disponibile fallito per l'azienda ${tenantId}`,
          errore instanceof Error ? errore.stack : undefined
        )
      }
    }
    // Email (solo col flag acceso): dopo gli avvisi in app e per TUTTE le aziende col modulo, non solo per
    // quelle con avvisi in app ancora da creare: se l'SMTP fallisce la chiave si rilascia e al giro dopo si
    // riprova anche quando l'avviso in app c'e' gia'. Un errore qui non tocca gli avvisi in app.
    if (avvisiEmailRentriAttivi()) {
      for (const tenantId of conModulo) {
        const esito = await this.emailIsolata(tenantId, () =>
          this.avvisiEmail.avvisaTransizione(tenantId, evento)
        )
        if (this.redisGiu(esito)) break
      }
    }
    if (errori > 0) {
      throw new Error(`Avvisi ente non disponibile: ${errori} aziende in errore, da ripetere`)
    }
    return totale
  }

  /** Un errore dell'email (SMTP, Redis, destinatari) si registra e basta: ne' gli avvisi in app ne' le altre aziende. */
  private async emailIsolata(
    tenantId: string,
    invio: () => Promise<EsitoEmailAvviso>
  ): Promise<EsitoEmailAvviso | null> {
    try {
      return await invio()
    } catch (errore: unknown) {
      this.logger.error(
        `Avviso email ente RENTRI fallito per l'azienda ${tenantId}`,
        errore instanceof Error ? errore.stack : undefined
      )
      return null
    }
  }

  /**
   * Redis e' uno solo per tutte le aziende: se non risponde si smette il giro (si riprova al prossimo) e si
   * scrive UN warn, senza id di azienda.
   */
  private redisGiu(esito: EsitoEmailAvviso | null): boolean {
    if (esito?.esito !== 'REDIS_NON_DISPONIBILE') return false
    this.logger.warn(
      'Avvisi email ente RENTRI: Redis non disponibile, nessuna email in questo giro'
    )
    return true
  }

  /**
   * Promemoria a 24 h: continuita' ancora accesa con l'ente operativo. Il chiamante lo invoca solo
   * quando i servizi che propongono la continuita' sono tutti `OPERATIVO`. Una volta al giorno per periodo.
   */
  async promemoriaContinuita(ora: Date): Promise<EsitoAvvisi> {
    const periodi = await this.sistema.rentriContinuitaPeriodo.findMany({
      where: {
        chiusoIl: null,
        apertoIl: { lte: new Date(ora.getTime() - SOGLIA_PROMEMORIA_CONTINUITA_MS) },
      },
      select: { id: true, tenantId: true, apertoIl: true },
      orderBy: { apertoIl: 'asc' },
      take: 200,
    })
    const totale: EsitoAvvisi = { aziende: 0, avvisiCreati: 0 }
    let errori = 0
    for (const p of periodi) {
      totale.aziende++
      try {
        totale.avvisiCreati += await this.creaPerAdmin(p.tenantId, {
          tipoEntita: TIPO_ENTITA_PERIODO_CONTINUITA,
          entitaId: p.id,
          titolo: TITOLO_PROMEMORIA_CONTINUITA,
          messaggio:
            "La continuità è accesa da oltre 24 ore e l'ente RENTRI risulta di nuovo operativo. " +
            'Se non serve più, spegnila dalla pagina Continuità RENTRI: i FIR già emessi in continuità restano cartacei.',
          dopo: new Date(ora.getTime() - SOGLIA_PROMEMORIA_CONTINUITA_MS),
          gravita: 'INFO',
        })
      } catch (errore: unknown) {
        errori++
        this.logger.error(
          `Promemoria continuità fallito per l'azienda ${p.tenantId}`,
          errore instanceof Error ? errore.stack : undefined
        )
      }
    }
    // Email (solo col flag acceso): una al giorno per periodo, chiave su Redis; errori isolati.
    if (avvisiEmailRentriAttivi()) {
      for (const p of periodi) {
        const esito = await this.emailIsolata(p.tenantId, () =>
          this.avvisiEmail.promemoriaContinuita(p.tenantId, p.id)
        )
        if (this.redisGiu(esito)) break
      }
    }
    if (errori > 0) throw new Error(`Promemoria continuità: ${errori} aziende in errore`)
    return totale
  }

  private testoNonDisponibile(evento: EventoStatoEnte): string {
    const quando = QUANDO_ROMA.format(evento.createdAt)
    const servizio = ETICHETTE[evento.servizio]
    const consiglia = serviziCheProponganoContinuita().includes(evento.servizio)
    const seguito = consiglia
      ? ' Se l’interruzione dura, un amministratore può passare alla continuità con FIR cartaceo vidimato.'
      : ''
    const comune = `${EFFETTI[evento.servizio]} Non ripetere le operazioni: vengono riprese al ritorno dell’ente.${seguito}`
    if (evento.fonte === 'DICHIARAZIONE') {
      const motivo = typeof evento.riepilogo.motivo === 'string' ? evento.riepilogo.motivo : ''
      return (
        `Segnalazione della piattaforma WasteFlow: il servizio «${servizio}» dell’ente RENTRI risulta non disponibile dal ${quando}.` +
        (motivo ? ` Motivo: ${motivo}.` : '') +
        ` ${comune}`
      )
    }
    const ente = evento.messaggioEnte
      ? ` Messaggio pubblicato dall’ente sul servizio: ${evento.messaggioEnte}`
      : ''
    return (
      `Secondo le verifiche di WasteFlow il servizio «${servizio}» dell’ente RENTRI non risponde dal ${quando}. ` +
      comune +
      ente
    )
  }

  /**
   * Crea l'avviso per ogni ADMIN dell'azienda che non l'ha gia' ricevuto (stessa entita' e stesso
   * titolo; con `dopo`, solo se l'ultimo e' piu' vecchio di `dopo`). Ritorna quanti ne ha creati.
   */
  private creaPerAdmin(
    tenantId: string,
    a: {
      tipoEntita: string
      entitaId: string
      titolo: string
      messaggio: string
      dopo: Date | null
      gravita: 'INFO' | 'WARNING'
    }
  ): Promise<number> {
    return nelContestoTenant(tenantId, async () => {
      const admin = await this.prisma.user.findMany({
        where: { tenantId, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
        select: { id: true },
      })
      if (admin.length === 0) {
        this.logger.warn(`Avviso ente RENTRI: azienda ${tenantId} senza ADMIN`)
        return 0
      }
      const gia = await this.prisma.notification.findMany({
        where: {
          tenantId,
          type: 'RENTRI_ENTE_NON_DISPONIBILE',
          relatedEntityType: a.tipoEntita,
          relatedEntityId: a.entitaId,
          title: a.titolo,
          userId: { in: admin.map(u => u.id) },
          ...(a.dopo ? { createdAt: { gt: a.dopo } } : {}),
        },
        select: { userId: true },
      })
      const avvisati = new Set(gia.map(n => n.userId))
      const daAvvisare = admin.filter(u => !avvisati.has(u.id))
      if (daAvvisare.length === 0) return 0
      const r = await this.prisma.notification.createMany({
        data: daAvvisare.map(u => ({
          tenantId,
          userId: u.id,
          type: 'RENTRI_ENTE_NON_DISPONIBILE' as const,
          title: a.titolo,
          message: a.messaggio,
          severity: a.gravita,
          relatedEntityType: a.tipoEntita,
          relatedEntityId: a.entitaId,
          actionUrl: '/rentri/continuita',
          isRead: false,
        })),
      })
      return r.count
    })
  }
}
