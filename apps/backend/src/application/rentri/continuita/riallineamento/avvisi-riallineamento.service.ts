import { Injectable, Logger } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Cron } from '@nestjs/schedule'
import { TenantContext } from '../../../../core/context/tenant-context'
import { segnalaErroreJob } from '../../../../core/monitoring/segnala-errore-job'
import { formattaDataItaliana, giornoItaliano } from '../../../../core/time/anno-italiano'
import {
  RIALLINEAMENTO_STATI,
  type RiallineamentoTipo,
} from '../../../../domain/rentri/continuita/codici'
import { PrismaSistemaService } from '../../../../infrastructure/persistence/prisma-sistema.service'
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service'
import { ModuliAttiviService } from '../../../admin/moduli-attivi.service'

/** Giorni di preavviso: l'avviso parte quando mancano 2 giorni (o meno) alla scadenza di una voce aperta. */
export const GIORNI_PREAVVISO_RIALLINEAMENTO = 2

const TIPO_ELENCO = 'ElencoRiallineamento'
const TIPO_VOCE = 'RentriRiallineamento'
const MS_GIORNO = 24 * 60 * 60 * 1000
const TERMINALI = ['FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE']
const STATI_APERTI = RIALLINEAMENTO_STATI.filter(s => !TERMINALI.includes(s))

const ETICHETTA: Readonly<Record<RiallineamentoTipo, string>> = {
  TRASMISSIONE_PERICOLOSO: 'trasmissione dei dati del FIR con rifiuti pericolosi',
  COPIA_CARTACEA: 'caricamento della copia cartacea del FIR',
  TRASMISSIONE_REGISTRO: 'trasmissione del registro',
  OPERAZIONE_SOSPESA: 'operazione sospesa su un FIR digitale',
  NUMERO_DA_ANNULLARE: 'numero di un FIR annullato da annullare presso l’ente',
  FIR_DIGITALE_DA_VERIFICARE: 'FIR digitale da verificare presso l’ente',
}

/**
 * Avvisi in app agli ADMIN e SUPER_ADMIN attivi per il riallineamento (tipo `RENTRI_CONTINUITA_RIALLINEAMENTO`):
 * - alla nascita dell'elenco di un periodo (una volta per utente e periodo);
 * - a 2 giorni dalla scadenza di una voce aperta (una volta per utente e voce, anche se poi la scadenza passa).
 * I termini sono sempre detti «indicativi» (§7 L4). Idempotente: ripetere una chiamata non duplica nulla.
 */
@Injectable()
export class AvvisiRiallineamentoService {
  private readonly logger = new Logger(AvvisiRiallineamentoService.name)
  /** Un solo giro alla volta in questo processo (fra processi regge il lock advisory per azienda). */
  private inEsecuzione = false

  constructor(
    private readonly prisma: PrismaService,
    private readonly sistema: PrismaSistemaService,
    private readonly moduli: ModuliAttiviService
  ) {}

  /** Avviso di nascita dell'elenco, solo se ha almeno una voce. Ritorna quanti avvisi ha creato. */
  async nascitaElenco(tenantId: string, periodoId: string, totaleVoci: number): Promise<number> {
    if (totaleVoci <= 0) return 0
    return this.unGiroAlloraPerAzienda(tenantId, async tx => {
      const admin = await tx.user.findMany({
        where: { tenantId, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
        select: { id: true },
      })
      if (admin.length === 0) return 0
      const gia = await tx.notification.findMany({
        where: {
          tenantId,
          type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
          relatedEntityId: periodoId,
          relatedEntityType: TIPO_ELENCO,
        },
        select: { userId: true },
      })
      const conAvviso = new Set(gia.map(n => n.userId))
      let create = 0
      for (const { id: userId } of admin) {
        if (conAvviso.has(userId)) continue
        await tx.notification.create({
          data: {
            tenantId,
            userId,
            type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
            title: 'Continuità RENTRI chiusa: elenco di riallineamento pronto',
            message:
              (totaleVoci === 1
                ? 'Alla chiusura della continuità è nata 1 voce da riallineare con il RENTRI. '
                : `Alla chiusura della continuità sono nate ${totaleVoci} voci da riallineare con il RENTRI. `) +
              'I termini indicati sono indicativi: da verificare.',
            severity: 'WARNING',
            relatedEntityId: periodoId,
            relatedEntityType: TIPO_ELENCO,
            actionUrl: '/rentri/continuita',
            isRead: false,
          },
        })
        create++
      }
      return create
    })
  }

  /**
   * Le voci aperte con scadenza entro 2 giorni (o gia' passata): un avviso per ADMIN e voce, una volta sola.
   * Salta le aziende senza il modulo `rentri`. Una scansione fra aziende: legge col client di sistema, scrive
   * nel contesto di ciascuna azienda.
   */
  async avvisaScadenze(adesso: Date = new Date()): Promise<number> {
    const oggi = giornoItaliano(adesso)
    const [a, m, g] = oggi.split('-').map(Number)
    const limite = new Date(Date.UTC(a, m - 1, g + GIORNI_PREAVVISO_RIALLINEAMENTO))
    const inizioOggi = new Date(Date.UTC(a, m - 1, g))

    const voci = await this.sistema.rentriRiallineamento.findMany({
      where: {
        stato: { in: [...STATI_APERTI] },
        scadenza: { not: null, lte: limite },
      },
      select: { id: true, tenantId: true, tipo: true, scadenza: true },
      orderBy: [{ tenantId: 'asc' }, { scadenza: 'asc' }, { id: 'asc' }],
      take: 5000,
    })
    if (voci.length === 0) return 0

    const perAzienda = new Map<string, typeof voci>()
    for (const v of voci) perAzienda.set(v.tenantId, [...(perAzienda.get(v.tenantId) ?? []), v])
    const abilitate = await this.moduli.tenantConModulo([...perAzienda.keys()], 'rentri')

    let create = 0
    for (const [tenantId, daAvvisare] of perAzienda) {
      if (!abilitate.has(tenantId)) continue
      try {
        create += await this.avvisaAzienda(tenantId, daAvvisare, inizioOggi)
      } catch (errore) {
        // Un'azienda che fallisce non ferma le altre.
        this.logger.error(
          `Avvisi di scadenza del riallineamento non creati (azienda ${tenantId})`,
          errore instanceof Error ? errore.stack : String(errore)
        )
        segnalaErroreJob('avvisaScadenzeRiallineamento', errore, { tenantId })
      }
    }
    return create
  }

  /**
   * Un giro alla volta per azienda, anche fra processi: la deduplica legge e poi scrive, quindi lettura e scritture
   * stanno nella stessa transaction sotto un lock advisory (come gli avvisi della conservazione).
   */
  private unGiroAlloraPerAzienda<R>(
    tenantId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<R>
  ): Promise<R> {
    return TenantContext.run({ tenantId }, () =>
      this.prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`rentri_riallineamento_avvisi:${tenantId}`}, 0))`
        return fn(tx)
      })
    )
  }

  private avvisaAzienda(
    tenantId: string,
    voci: ReadonlyArray<{ id: string; tipo: string; scadenza: Date | null }>,
    inizioOggi: Date
  ): Promise<number> {
    return this.unGiroAlloraPerAzienda(tenantId, async tx => {
      const admin = await tx.user.findMany({
        where: { tenantId, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
        select: { id: true },
      })
      if (admin.length === 0) return 0
      const gia = await tx.notification.findMany({
        where: {
          tenantId,
          type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
          relatedEntityType: TIPO_VOCE,
          relatedEntityId: { in: voci.map(v => v.id) },
        },
        select: { userId: true, relatedEntityId: true },
      })
      const fatti = new Set(gia.map(n => `${n.userId}:${n.relatedEntityId}`))
      let create = 0
      for (const voce of voci) {
        if (!voce.scadenza) continue
        const giorni = Math.round((voce.scadenza.getTime() - inizioOggi.getTime()) / MS_GIORNO)
        const quando =
          giorni < 0
            ? 'è scaduto'
            : giorni === 0
              ? 'scade oggi'
              : giorni === 1
                ? 'scade domani'
                : `scade tra ${giorni} giorni`
        const etichetta = ETICHETTA[voce.tipo as RiallineamentoTipo] ?? voce.tipo
        for (const { id: userId } of admin) {
          if (fatti.has(`${userId}:${voce.id}`)) continue
          await tx.notification.create({
            data: {
              tenantId,
              userId,
              type: 'RENTRI_CONTINUITA_RIALLINEAMENTO',
              title: 'Riallineamento RENTRI: voce in scadenza',
              message:
                `Per la voce «${etichetta}» il termine indicativo del ${formattaDataItaliana(voce.scadenza)} ` +
                `${quando}: aprire l’elenco di riallineamento.`,
              severity: giorni < 0 ? 'ERROR' : 'WARNING',
              relatedEntityId: voce.id,
              relatedEntityType: TIPO_VOCE,
              actionUrl: '/rentri/continuita',
              isRead: false,
            },
          })
          create++
        }
      }
      return create
    })
  }

  /** Ogni mattina alle 8 (Roma): i termini si contano in giorni, non servono giri piu' frequenti. */
  @Cron('0 8 * * *', { timeZone: 'Europe/Rome' })
  async controllaScadenze(): Promise<void> {
    if (this.inEsecuzione) {
      this.logger.warn(
        'Controllo delle scadenze del riallineamento RENTRI ancora in corso: giro saltato'
      )
      return
    }
    this.inEsecuzione = true
    try {
      const n = await this.avvisaScadenze()
      if (n > 0) this.logger.log(`Avvisi di scadenza del riallineamento RENTRI creati: ${n}`)
    } catch (errore) {
      this.logger.error(
        'Controllo delle scadenze del riallineamento RENTRI fallito',
        errore instanceof Error ? errore.stack : String(errore)
      )
      segnalaErroreJob('controllaScadenzeRiallineamento', errore)
    } finally {
      this.inEsecuzione = false
    }
  }
}
