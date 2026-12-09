import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { Injectable, Optional } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { LoggerService } from '../../core/logger/logger.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { PrismaSistemaService } from '../persistence/prisma-sistema.service'
import { PrismaService } from '../persistence/prisma.service'
import { TenantContext } from '../../core/context/tenant-context'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import { RentriCredentialResolver } from '../rentri/rentri-credential.resolver'
import { TrasmissioniRegistroRepository } from '../../application/rentri/registro/trasmissioni-registro.repository'
import { inviiRegistroAttivi } from '../../application/rentri/registro/invii-registro-attivi'
import { TrasmettiLottoRegistroUseCase } from '../../application/rentri/registro/trasmetti-lotto-registro.use-case'
import { SOGLIA_STALLO_RENTRI_MS } from '../../application/rentri/sync-fir-to-rentri.use-case'
import { DisponibilitaRentriService } from '../rentri/disponibilita/disponibilita-rentri.service'
import { pausaPerServizio, ruotaPerQuota } from '../rentri/disponibilita/pausa-per-servizio'

/** Movimenti adottati al massimo per giro e per tipo (D14). */
const LIMITE_ADOZIONE = 1000

/**
 * Trasmette a RENTRI il registro di carico/scarico (F2-9, D14), ogni 10 minuti.
 *
 * Per ogni azienda ACTIVE/TRIAL con certificato RENTRI, nel suo contesto:
 * (1) stalli `IN_INVIO` -> `INCERTA`; (2) ripresa delle attese di esito;
 * (3) adozione dei movimenti (automatici e correzioni); (4) un lotto per
 * ogni registro con identificativo RENTRI (saltato se `RENTRI_REGISTRO_INVII_ATTIVI=false`).
 *
 * Il job chiama solo use case e repository esistenti: nessuna ritrasmissione
 * propria. Un errore su una fase, un registro o un'azienda non ferma gli altri.
 * `GIA_IN_CORSO` (try-lock della prenotazione, altro processo) e' normale.
 * Un flag in memoria evita due giri sovrapposti nello stesso processo; fra
 * processi basta la prenotazione. I log riportano solo id tecnici e conteggi,
 * mai il corpo inviato (D15).
 */
@Injectable()
export class RentriRegistroTrasmissioneJob {
  /** K7: avanza a ogni giro ridotto della ripartenza, cosi' le aziende ruotano. */
  private offsetRipartenza = 0

  private inEsecuzione = false

  constructor(
    private readonly sistema: PrismaSistemaService,
    private readonly prisma: PrismaService,
    private readonly credenziali: RentriCredentialResolver,
    private readonly repo: TrasmissioniRegistroRepository,
    private readonly trasmetti: TrasmettiLottoRegistroUseCase,
    private readonly logger: LoggerService,
    private readonly moduli: ModuliAttiviService,
    // K7: stato dell'ente (servizio DATI_REGISTRI). Opzionale: senza, nessuna pausa.
    @Optional() private readonly disponibilita?: DisponibilitaRentriService
  ) {
    this.logger.setContext(RentriRegistroTrasmissioneJob.name)
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async eseguiTrasmissione(): Promise<void> {
    if (this.inEsecuzione) {
      this.logger.warn('Giro di trasmissione del registro RENTRI ancora in corso: salto questo')
      return
    }
    this.inEsecuzione = true
    try {
      // Interruttore di emergenza: gli invii si saltano, la ripresa degli esiti (GET) prosegue.
      // Un solo avviso per giro, non uno per azienda o registro.
      const invii = inviiRegistroAttivi()
      if (!invii) {
        this.logger.warn(
          'Invii RENTRI sospesi (RENTRI_REGISTRO_INVII_ATTIVI=false): si leggono solo gli esiti'
        )
      }
      // K7, DOPO l'interruttore (che resta valutato prima e invariato): con l'ente fermo o in ripresa
      // restano solo le fasi locali (stalli, adozione); ripresa degli esiti e invii parlano con l'ente
      // e si saltano. Con l'ente operativo e gli invii spenti la ripresa degli esiti continua (21/11).
      const pausa = await pausaPerServizio(this.disponibilita, 'DATI_REGISTRI')
      if (pausa.inPausa) {
        this.logger.info('Registro RENTRI: ente in pausa, nessuna chiamata (solo fasi locali)', {
          stato: pausa.stato,
        })
      }
      const candidati = await this.sistema.tenant.findMany({
        where: escludiPiattaforma({ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }),
        select: { id: true },
      })

      // Solo le aziende col modulo rentri (D4b): UNA query per tutte, senza N+1.
      const conModulo = await this.moduli.tenantConModulo(
        candidati.map(t => t.id),
        'rentri'
      )
      const conModuloTutti = candidati.filter(t => conModulo.has(t.id))
      // Ripartenza graduale: un quarto delle aziende per giro (a rotazione: l'offset avanza a ogni giro ridotto).
      // In pausa le fasi locali girano per tutte le aziende (non toccano l'ente): la quota vale solo fuori pausa.
      const tenants = pausa.inPausa
        ? conModuloTutti
        : ruotaPerQuota(conModuloTutti, pausa.quota, this.offsetRipartenza)
      if (!pausa.inPausa && tenants.length < conModuloTutti.length) {
        this.offsetRipartenza += tenants.length
        this.logger.info('Registro RENTRI in ripartenza: giro ridotto', {
          aziende: tenants.length,
          aziendeTotali: conModuloTutti.length,
        })
      }
      let aziendeInErrore = 0
      for (const tenant of tenants) {
        const ok = await this.giroAzienda(tenant.id, invii, pausa.inPausa)
        if (!ok) aziendeInErrore++
      }
      this.logger.info('Giro di trasmissione del registro RENTRI completato', {
        tenantTotali: tenants.length,
        aziendeInErrore,
      })
    } catch (error: unknown) {
      this.logger.error(
        'Giro di trasmissione del registro RENTRI fallito',
        error instanceof Error ? error : new Error(String(error))
      )
      segnalaErroreJob('eseguiTrasmissione', error)
    } finally {
      this.inEsecuzione = false
    }
  }

  /** @returns false se almeno una fase o un registro dell'azienda ha avuto un errore. */
  private async giroAzienda(
    tenantId: string,
    invii: boolean,
    enteInPausa = false
  ): Promise<boolean> {
    let pulito = true
    const errore = (fase: string, error: unknown) => {
      pulito = false
      this.logger.error(
        `Trasmissione registro RENTRI: fase "${fase}" fallita, si prosegue`,
        error instanceof Error ? error : new Error(String(error)),
        { tenantId }
      )
      segnalaErroreJob('eseguiTrasmissione', error, { tenantId, fase })
    }

    try {
      const haCredenziale = await TenantContext.run(
        { tenantId },
        async () => await this.credenziali.haCredenziale(tenantId)
      )
      if (!haCredenziale) {
        this.logger.debug(`azienda ${tenantId} senza certificato RENTRI: saltata`, { tenantId })
        return true
      }
    } catch (error: unknown) {
      errore('certificato', error)
      return false
    }

    const fasi: Array<[string, () => Promise<unknown>]> = [
      [
        'stalli',
        () => this.repo.stalliInInvio(tenantId, new Date(Date.now() - SOGLIA_STALLO_RENTRI_MS)),
      ],
      // La ripresa degli esiti legge dall'ente: con l'ente in pausa si salta.
      ...(enteInPausa
        ? []
        : [
            ['ripresa', () => this.trasmetti.riprendiAttese(tenantId)] as [
              string,
              () => Promise<unknown>,
            ],
          ]),
      ['adozione automatiche', () => this.repo.adottaAutomatiche(tenantId, LIMITE_ADOZIONE)],
      ['adozione correzioni', () => this.repo.adottaCorrezioni(tenantId, LIMITE_ADOZIONE)],
    ]
    for (const [nome, esegui] of fasi) {
      try {
        await TenantContext.run({ tenantId }, async () => await esegui())
      } catch (error: unknown) {
        errore(nome, error)
      }
    }

    if (!invii || enteInPausa) return pulito

    let registri: Array<{ id: string }>
    try {
      registri = await TenantContext.run(
        { tenantId },
        async () =>
          await this.prisma.registroRifiuti.findMany({
            where: { tenantId, identificativoRentri: { not: null }, rentriChiusoIl: null },
            select: { id: true },
          })
      )
    } catch (error: unknown) {
      errore('elenco registri', error)
      return false
    }

    for (const registro of registri) {
      try {
        const esito = await TenantContext.run(
          { tenantId },
          async () => await this.trasmetti.trasmettiRegistro(tenantId, registro.id)
        )
        if (esito.esito === 'SENZA_CERTIFICATO') {
          // Certificato sparito durante il giro: non e' un guasto, si salta l'azienda.
          this.logger.debug(`azienda ${tenantId} senza certificato RENTRI: saltata`, { tenantId })
          break
        }
        if (esito.esito !== 'NIENTE' && esito.esito !== 'GIA_IN_CORSO') {
          this.logger.info('Registro RENTRI: lotto elaborato', {
            tenantId,
            registroId: registro.id,
            esito: esito.esito,
            trasmesse: esito.trasmesse,
            rifiutate: esito.rifiutate,
            incerte: esito.incerte ?? 0,
            nonTrasmissibili: esito.nonTrasmissibili,
            inAttesa: esito.inAttesa,
            attesaEsito: esito.attesaEsito,
          })
        }
      } catch (error: unknown) {
        errore('invio', error)
      }
    }
    return pulito
  }
}
