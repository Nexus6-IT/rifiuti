import { Injectable } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { TenantContext } from '../../core/context/tenant-context'
import { TemplateService } from '../../infrastructure/email/template.service'
import { EmailService } from '../../infrastructure/email/email.service'
import { LoggerService } from '../../core/logger/logger.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { calcolaGiorniAllaScadenzaCertificato } from '../../infrastructure/rentri/rentri-certificato-scadenza.util'
import { calcolaScadenza } from './scadenza-controparte.util'
import { FILTRO_AZIENDE_TENUTE_AL_MUD } from '../mud/mud-obbligo.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { MudVersionRegistry } from '../mud/export/mud-version.registry'
import {
  formattaDataItaliana,
  giornoItaliano,
  inizioGiornoItaliano,
} from '../../core/time/anno-italiano'
import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../billing/contratto-gruppo.service'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'
import {
  annotazioniPiuVecchieDaTrasmettere,
  scadenzaTrasmissione,
} from '../rentri/registro/scadenza-trasmissione-rentri'

/**
 * Deadline Checker Service
 *
 * Scheduled jobs for monitoring compliance deadlines:
 * - MUD report submission deadlines (scadenza dal registro dei tracciati, per anno dei dati;
 *   30 aprile dell'anno dopo come ripiego se l'anno non è censito)
 * - Register vidimazione deadlines
 * - Authorization expiration dates
 */
@Injectable()
export class DeadlineCheckerService {
  // Notification intervals (days before deadline)
  private readonly NOTIFICATION_INTERVALS = [30, 15, 7, 3, 1]

  // Finestra di deduplicazione: una notifica dello stesso tipo per la stessa
  // entità non va ripetuta se ne esiste già una creata in questi giorni.
  // Settimanale (non giornaliera) perché uno stato "già scaduto" resta tale
  // ogni giorno finché non viene risolto — un avviso quotidiano identico
  // smetterebbe di essere letto, ottenendo l'effetto opposto a quello voluto.
  private readonly NOTIFICATION_DEDUP_GIORNI = 7

  // Termine mensile di trasmissione del registro RENTRI: l'avviso parte da qui in poi (giorni).
  private readonly TERMINE_TRASMISSIONE_PREAVVISO_GIORNI = 5

  constructor(
    private readonly prisma: PrismaService,
    private readonly sistema: PrismaSistemaService,
    private readonly templateService: TemplateService,
    private readonly emailService: EmailService,
    private readonly logger: LoggerService,
    private readonly registry: MudVersionRegistry,
    private readonly moduli: ModuliAttiviService
  ) {
    this.logger.setContext(DeadlineCheckerService.name)
  }

  /**
   * Esegue `fn` nel contesto dell'azienda indicata: il client dell'applicazione
   * imposta il tenant per transazione solo se lo store lo contiene. Le scansioni su
   * tutte le aziende restano sul client di sistema; ogni lettura o scrittura di una
   * singola azienda passa di qui. L'`await` dentro la callback e' necessario: le
   * PrismaPromise sono lazy e partirebbero fuori dal contesto.
   */
  private nelContestoAzienda<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    return TenantContext.run({ tenantId }, async () => await fn())
  }

  /**
   * Check MUD deadlines daily at 8:00 AM
   * Sends reminder notifications at 30, 15, 7, 3, and 1 days before deadline.
   * La scadenza viene dal registro dei tracciati (`MudVersionRegistry`), con il 30 aprile
   * dell'anno dopo come ripiego (scritto nel log). Nessun promemoria dopo la presentazione.
   */
  @Cron(CronExpression.EVERY_DAY_AT_8AM)
  async checkMudDeadlines(): Promise<void> {
    this.logger.info('Starting MUD deadline check')

    try {
      const today = new Date()
      // Calendario di Roma, non l'orario del server (il processo gira in UTC).
      const oggi = giornoItaliano(today) // 'AAAA-MM-GG'
      const previousYear = Number(oggi.slice(0, 4)) - 1

      // Scadenza di presentazione dei dati dell'anno precedente, dal registro dei tracciati
      const { data: dataScadenza, fonte } = this.registry.scadenzaPresentazione(previousYear)
      const [annoScad, meseScad, giornoScad] = dataScadenza.split('-').map(Number)
      const deadline = new Date(Date.UTC(annoScad, meseScad - 1, giornoScad, 12))
      const [annoOggi, meseOggi, giornoOggi] = oggi.split('-').map(Number)
      const daysUntilDeadline = Math.round(
        (deadline.getTime() - Date.UTC(annoOggi, meseOggi - 1, giornoOggi, 12)) /
          (1000 * 60 * 60 * 24)
      )

      // Skip if deadline has passed or too far in future
      if (daysUntilDeadline < 0 || daysUntilDeadline > 30) {
        this.logger.debug(`MUD deadline is ${daysUntilDeadline} days away, skipping notifications`)
        return
      }
      // Check if we should send notifications today
      if (!this.NOTIFICATION_INTERVALS.includes(daysUntilDeadline)) {
        this.logger.debug(`No notification scheduled for ${daysUntilDeadline} days before deadline`)
        return
      }

      // solo nei giorni in cui la scadenza si usa davvero: il job gira ogni giorno
      if (fonte === 'ORDINARIA') {
        this.logger.warn(
          `Scadenza MUD per i dati ${previousYear} non censita nel registro dei tracciati: uso la scadenza ordinaria del ${formattaDataItaliana(deadline)}`
        )
      }

      this.logger.info(`Sending MUD deadline reminders: ${daysUntilDeadline} days remaining`)

      // Find all active tenants with MUD reports for previous year. Le aziende segnate come
      // non tenute al MUD (A-W-10) restano fuori: niente MUDReport, notifiche né email.
      // Sistema: scansione di tutte le aziende attive, senza un'azienda nota in partenza
      const tenants = await this.sistema.tenant.findMany({
        // Stato operativo della radice del gruppo (come i job RENTRI), non della riga stessa.
        where: escludiPiattaforma({
          AND: [{ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }, FILTRO_AZIENDE_TENUTE_AL_MUD],
        }),
        include: {
          mudReports: {
            where: {
              year: previousYear,
            },
          },
          users: {
            where: {
              role: {
                in: ['ADMIN', 'OPERATOR'], // Only notify admins and operators
              },
              disabilitatoIl: null,
            },
          },
        },
      })

      let notificationsSent = 0

      for (const tenant of tenants) {
        // Get or create MUD report for previous year
        let mudReport = tenant.mudReports[0]

        if (!mudReport) {
          this.logger.info(
            `Creating draft MUD report for tenant ${tenant.id}, year ${previousYear}`
          )
          try {
            // upsert: un export o un salvataggio di integrazioni può creare il record
            // nello stesso momento (G3-C-03)
            mudReport = await this.nelContestoAzienda(tenant.id, () =>
              this.prisma.mUDReport.upsert({
                where: { tenantId_year: { tenantId: tenant.id, year: previousYear } },
                create: {
                  tenantId: tenant.id,
                  year: previousYear,
                  status: 'DRAFT',
                  reportData: {},
                },
                update: {},
              })
            )
          } catch (error) {
            if ((error as { code?: string })?.code !== 'P2002') throw error
            const esistente = await this.nelContestoAzienda(tenant.id, () =>
              this.prisma.mUDReport.findUnique({
                where: { tenantId_year: { tenantId: tenant.id, year: previousYear } },
              })
            )
            if (!esistente) throw error
            mudReport = esistente
          }
        }

        // Nessun promemoria dopo la presentazione
        if (mudReport.status === 'SUBMITTED') continue

        const urlPaginaMud = `/mud?anno=${previousYear}`
        const titolo = `Promemoria scadenza MUD ${previousYear + 1} (dati ${previousYear})`
        const dataScadenzaIt = formattaDataItaliana(deadline)

        // Send notifications to all admin/operator users
        for (const user of tenant.users) {
          // La notifica in applicazione va creata PRIMA e a parte
          // dall'invio email: un guasto SMTP non deve sopprimere l'unico
          // canale che funziona sempre (stesso principio applicato agli
          // altri due rami dello scadenzario).
          try {
            await this.nelContestoAzienda(tenant.id, () =>
              this.prisma.notification.create({
                data: {
                  tenantId: tenant.id,
                  userId: user.id,
                  type: 'MUD_DEADLINE_APPROACHING',
                  title: titolo,
                  message: `${daysUntilDeadline === 1 ? 'Manca 1 giorno' : `Mancano ${daysUntilDeadline} giorni`} alla scadenza del MUD ${previousYear + 1} (dati ${previousYear}), il ${dataScadenzaIt}: aprire la pagina MUD per i controlli e la conferma.`,
                  severity: daysUntilDeadline <= 7 ? 'WARNING' : 'INFO',
                  actionUrl: urlPaginaMud,
                  isRead: false,
                },
              })
            )
            notificationsSent++
          } catch (error) {
            this.logger.error(`Creazione avviso MUD fallita per ${user.email}`, error)
            continue
          }

          // Invio email isolato: un guasto SMTP viene solo loggato, la
          // notifica in applicazione creata sopra resta comunque valida.
          try {
            const html = await this.templateService.renderMudDeadlineReminder({
              recipientName: `${user.firstName} ${user.lastName}`,
              year: previousYear + 1,
              deadline: dataScadenzaIt,
              daysRemaining: daysUntilDeadline,
              companyName: tenant.ragioneSociale,
              referenceYear: previousYear,
              mudUrl: `${process.env.PUBLIC_URL || 'https://wasteflow.app'}${urlPaginaMud}`,
            })

            await this.emailService.sendEmail({
              to: user.email,
              subject: `[WasteFlow] ${titolo}`,
              html,
            })

            this.logger.debug(`Sent MUD reminder to ${user.email}`)
          } catch (error) {
            this.logger.error(
              `Invio email promemoria MUD fallito per ${user.email} (notifica in app comunque creata)`,
              error
            )
          }
        }
      }

      this.logger.info(`MUD deadline check completed: ${notificationsSent} notifications sent`)
    } catch (error) {
      this.logger.error('Failed to check MUD deadlines', error)
      segnalaErroreJob('checkMudDeadlines', error)
    }
  }

  /**
   * Check vidimazione (register validation) deadlines daily at 9:00 AM
   * TODO: Implement when Register entities are added to schema
   */
  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async checkVidimazioneDeadlines(): Promise<void> {
    this.logger.info('Starting vidimazione deadline check')

    try {
      // TODO: Implement when Register models are added
      // - Query registers needing vidimazione
      // - Check deadline (typically 60 days from first use)
      // - Send reminders using templateService.renderVidimazioneReminder()

      this.logger.debug('Vidimazione deadline check not yet implemented (awaiting Register schema)')
    } catch (error) {
      this.logger.error('Failed to check vidimazione deadlines', error)
      segnalaErroreJob('checkVidimazioneDeadlines', error)
    }
  }

  /**
   * Controllo giornaliero (10:00) delle scadenze delle autorizzazioni degli
   * impianti, su `AutorizzazioneImpianto.dataScadenza`.
   *
   * Stessa forma di `checkMudDeadlines`: avvisa agli intervalli previsti da
   * `NOTIFICATION_INTERVALS` finché la scadenza è futura; un'autorizzazione
   * già scaduta non deve restare silenziosa, quindi viene segnalata con
   * severità maggiore (ERROR) ogni `NOTIFICATION_DEDUP_GIORNI` (7) giorni,
   * finché non viene rinnovata — non ogni giorno: la deduplicazione
   * settimanale si applica anche allo stato "già scaduto".
   *
   * Task 3 dello scadenzario: lo stesso controllo copre anche la scadenza
   * dell'iscrizione all'Albo Gestori dei trasportatori
   * (`Trasportatore.scadenzaIscrizione`) e la scadenza dell'autorizzazione
   * dei destinatari (`Destinatario.scadenzaAutorizzazione`) — dato prima
   * inesistente in anagrafica. Entrambe facoltative: le anagrafiche senza
   * scadenza valorizzata non generano alcun avviso, non essendocene una da
   * confrontare.
   */
  @Cron(CronExpression.EVERY_DAY_AT_10AM)
  async checkAuthorizationExpirations(): Promise<void> {
    this.logger.info('Avvio controllo scadenza autorizzazioni impianto')

    try {
      const oggi = new Date()
      const massimoGiorniAvviso = Math.max(...this.NOTIFICATION_INTERVALS)
      const limite = new Date(oggi)
      limite.setDate(limite.getDate() + massimoGiorniAvviso)

      // Un'autorizzazione già scaduta ha dataScadenza nel passato, quindi
      // rientra comunque nel filtro `lte: limite`.
      // Sistema: scansione delle autorizzazioni di tutte le aziende
      const autorizzazioni = await this.sistema.autorizzazioneImpianto.findMany({
        where: {
          dataScadenza: { not: null, lte: limite },
        },
      })

      // NOTA: qui NON si esce con un `return` anticipato quando l'elenco è
      // vuoto (come faceva la prima versione del Task 1) — il metodo deve
      // proseguire fino ai blocchi trasportatori/destinatari del Task 3 più
      // sotto, che condividono la stessa `limite` ma interrogano tabelle
      // diverse. Il ciclo `for` seguente è comunque un no-op su un array
      // vuoto, quindi non serve altro guard.
      if (autorizzazioni.length === 0) {
        this.logger.debug('Nessuna autorizzazione impianto in scadenza o scaduta')
      }

      const tenantIds = [...new Set(autorizzazioni.map(a => a.tenantId))]
      const utenti =
        tenantIds.length > 0
          ? // Sistema: utenti di piu' aziende in una sola lettura
            await this.sistema.user.findMany({
              where: {
                tenantId: { in: tenantIds },
                role: { in: ['ADMIN', 'OPERATOR'] },
                disabilitatoIl: null,
              },
              include: { tenant: true },
            })
          : []

      let notificationsSent = 0

      for (const autorizzazione of autorizzazioni) {
        const dataScadenza = autorizzazione.dataScadenza as Date
        // Stessa formula usata per trasportatori/destinatari qui sotto e per
        // l'avviso "a scelta" nel form FIR (Task 4): estratta in
        // `calcolaScadenza` per non tenerne due copie.
        // `dataScadenza` è sempre valorizzata qui (filtro `not: null` nella
        // query sopra), quindi `giorniAllaScadenza` non è mai `null`.
        const esito = calcolaScadenza(dataScadenza, oggi)
        const giorniAllaScadenza = esito.giorniAllaScadenza as number
        const scaduta = esito.scaduta

        // Finché non è scaduta, avvisare solo agli intervalli previsti,
        // esattamente come per il MUD.
        if (!scaduta && !this.NOTIFICATION_INTERVALS.includes(giorniAllaScadenza)) {
          continue
        }

        // Deduplicazione settimanale: se questa autorizzazione ha già
        // generato una notifica negli ultimi 7 giorni, non se ne crea
        // un'altra identica oggi (vale sia per l'avviso preventivo sia per
        // lo stato "già scaduta").
        const giaNotificata = await this.esisteNotificaRecente(
          autorizzazione.tenantId,
          'AUTORIZZAZIONE_IN_SCADENZA',
          autorizzazione.id,
          'AutorizzazioneImpianto'
        )
        if (giaNotificata) {
          this.logger.debug(
            `Autorizzazione ${autorizzazione.estremi} già notificata negli ultimi ${this.NOTIFICATION_DEDUP_GIORNI} giorni, salto`
          )
          continue
        }

        const dataScadenzaFormattata = dataScadenza.toLocaleDateString('it-IT', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })

        const titolo = scaduta
          ? `Autorizzazione ${autorizzazione.estremi} scaduta`
          : `Promemoria scadenza autorizzazione ${autorizzazione.estremi}`
        const messaggio = scaduta
          ? `L'autorizzazione ${autorizzazione.estremi} è scaduta il ${dataScadenzaFormattata}.`
          : `L'autorizzazione ${autorizzazione.estremi} scadrà fra ${giorniAllaScadenza} giorni, il ${dataScadenzaFormattata}.`

        const destinatari = utenti.filter(u => u.tenantId === autorizzazione.tenantId)

        for (const utente of destinatari) {
          // La notifica in applicazione va creata PRIMA e a parte
          // dall'invio email (stesso principio già applicato in
          // `elaboraScadenzaControparte`): un guasto SMTP non deve
          // sopprimere l'unico canale che funziona sempre. Se la
          // creazione stessa fallisce, si salta l'utente senza tentare
          // l'email.
          try {
            await this.nelContestoAzienda(autorizzazione.tenantId, () =>
              this.prisma.notification.create({
                data: {
                  tenantId: autorizzazione.tenantId,
                  userId: utente.id,
                  type: 'AUTORIZZAZIONE_IN_SCADENZA',
                  title: titolo,
                  message: messaggio,
                  severity: scaduta ? 'ERROR' : 'WARNING',
                  relatedEntityId: autorizzazione.id,
                  relatedEntityType: 'AutorizzazioneImpianto',
                  // Idem: nessuna pagina esiste per questa entità, quindi
                  // nessun actionUrl (campo facoltativo in schema).
                  actionUrl: undefined,
                  isRead: false,
                },
              })
            )
            notificationsSent++
          } catch (error) {
            this.logger.error(
              `Creazione avviso scadenza autorizzazione fallita per ${utente.email}`,
              error
            )
            continue
          }

          // Invio email isolato: un guasto SMTP viene solo loggato, la
          // notifica in applicazione creata sopra resta comunque valida.
          try {
            const html = await this.templateService.renderAuthorizationExpiration({
              recipientName: `${utente.firstName} ${utente.lastName}`,
              authorizationType: 'Autorizzazione impianto',
              authorizationNumber: autorizzazione.estremi,
              expirationDate: dataScadenzaFormattata,
              isExpired: scaduta,
              daysRemaining: scaduta ? undefined : giorniAllaScadenza,
              companyName: utente.tenant?.ragioneSociale ?? '',
              issuingAuthority: '',
              activities: [
                ...(autorizzazione.operazioniRecupero ?? []),
                ...(autorizzazione.operazioniSmaltimento ?? []),
              ],
              // Nessuna pagina di dettaglio esiste per le autorizzazioni
              // impianto in app.routes.ts (correzione di revisione, rilievo
              // critico): niente URL inventato — meglio nessun link che uno
              // che promette una destinazione e riporta al cruscotto.
              authorizationUrl: undefined,
            })

            await this.emailService.sendEmail({
              to: utente.email,
              subject: scaduta
                ? '[WasteFlow] URGENTE: Autorizzazione impianto scaduta'
                : '[WasteFlow] Promemoria scadenza autorizzazione impianto',
              html,
            })

            this.logger.debug(`Avviso scadenza autorizzazione inviato a ${utente.email}`)
          } catch (error) {
            this.logger.error(
              `Invio email scadenza autorizzazione fallito per ${utente.email} (notifica in app comunque creata)`,
              error
            )
          }
        }
      }

      // Trasportatori: stessa finestra `limite` calcolata sopra.
      // Sistema: scansione dei trasportatori di tutte le aziende
      const trasportatori = await this.sistema.trasportatore.findMany({
        where: { scadenzaIscrizione: { not: null, lte: limite } },
        include: { ditta: { select: { ragioneSociale: true } } },
      })
      notificationsSent += await this.elaboraScadenzaControparte(
        trasportatori.map(t => ({
          id: t.id,
          tenantId: t.tenantId,
          scadenza: t.scadenzaIscrizione as Date,
          identificativo: t.numeroIscrizione,
          ragioneSociale: t.ditta.ragioneSociale,
        })),
        {
          notificationType: 'TRASPORTATORE_ISCRIZIONE_IN_SCADENZA',
          relatedEntityType: 'Trasportatore',
          etichetta: 'iscrizione',
          actionUrl: '/trasportatori',
          counterpartyKind: 'trasportatore',
          tipoDato: 'Iscrizione Albo Gestori Ambientali',
        }
      )

      // Destinatari: stessa finestra `limite` calcolata sopra.
      // Sistema: scansione dei destinatari di tutte le aziende
      const destinatari = await this.sistema.destinatario.findMany({
        where: { scadenzaAutorizzazione: { not: null, lte: limite } },
        include: { ditta: { select: { ragioneSociale: true } } },
      })
      notificationsSent += await this.elaboraScadenzaControparte(
        destinatari.map(d => ({
          id: d.id,
          tenantId: d.tenantId,
          scadenza: d.scadenzaAutorizzazione as Date,
          identificativo: d.numeroAutorizzazione,
          ragioneSociale: d.ditta.ragioneSociale,
        })),
        {
          notificationType: 'DESTINATARIO_AUTORIZZAZIONE_IN_SCADENZA',
          relatedEntityType: 'Destinatario',
          etichetta: 'autorizzazione',
          actionUrl: '/destinatari',
          counterpartyKind: 'destinatario',
          tipoDato: 'Autorizzazione destinatario',
        }
      )

      this.logger.info(
        `Controllo scadenza autorizzazioni impianto completato: ${notificationsSent} notifiche inviate`
      )
    } catch (error) {
      this.logger.error('Controllo scadenza autorizzazioni impianto fallito', error)
      segnalaErroreJob('checkAuthorizationExpirations', error)
    }
  }

  /**
   * Elabora un elenco di record con scadenza (trasportatori o destinatari,
   * Task 3 dello scadenzario) con la stessa logica di preavviso/scaduto già
   * usata per le autorizzazioni impianto: avvisa agli intervalli previsti da
   * `NOTIFICATION_INTERVALS`, poi ogni `NOTIFICATION_DEDUP_GIORNI` (7) giorni
   * con severità ERROR una volta scaduta — non ogni giorno, stessa
   * deduplicazione settimanale del resto dello scadenzario. Fattorizzata qui
   * perché la logica è identica per le due anagrafiche — cambiano il tipo di
   * notifica, il testo e l'URL. Manda anche l'email (correzione di revisione:
   * prima creava solo la notifica in applicazione, lasciando all'oscuro chi
   * non apre WasteFlow che un'autorizzazione di un destinatario o
   * l'iscrizione di un trasportatore è scaduta) con il template DEDICATO
   * `counterparty-expiration` — MAI `authorization-expiration` (correzione
   * di revisione, giro 2, rilievo critico): un trasportatore o un
   * destinatario è un soggetto TERZO in anagrafica, non l'azienda
   * dell'utente che riceve l'email. Il modello delle autorizzazioni impianto
   * dice "l'autorizzazione della tua azienda" e minaccia sanzioni penali a
   * carico del lettore: falso in questo scenario, dove il rischio per chi
   * legge è affidare un formulario a una controparte non più in regola, non
   * un reato proprio.
   *
   * `notificationType`/`relatedEntityType` sono DISTINTI per trasportatori e
   * destinatari (e distinti da `AUTORIZZAZIONE_IN_SCADENZA`): senza questa
   * distinzione, la dedup su `esisteNotificaRecente` — che confronta
   * `type`+`relatedEntityId`+`relatedEntityType` — potrebbe far sì che una
   * notifica di una semantica ne sopprima un'altra a parità di id (stesso
   * principio già applicato a Task 2 per il certificato RENTRI illeggibile).
   *
   * `opts.actionUrl` resta RELATIVO (usato per la notifica in applicazione,
   * dove è corretto così com'è): l'URL assoluto per l'email si costruisce a
   * parte con `buildEmailUrl` (correzione di revisione, rilievo importante:
   * un link relativo dentro un messaggio di posta non è risolvibile da
   * nessun client).
   *
   * Ritorna il numero di notifiche effettivamente create.
   */
  private async elaboraScadenzaControparte(
    record: Array<{
      id: string
      tenantId: string
      scadenza: Date
      identificativo: string
      ragioneSociale?: string
    }>,
    opts: {
      notificationType:
        | 'TRASPORTATORE_ISCRIZIONE_IN_SCADENZA'
        | 'DESTINATARIO_AUTORIZZAZIONE_IN_SCADENZA'
      relatedEntityType: 'Trasportatore' | 'Destinatario'
      etichetta: string // "iscrizione" | "autorizzazione", per i testi
      actionUrl: string
      // Quale dei due casi è, per il testo del template dedicato
      // `counterparty-expiration` (distingue "iscrizione Albo" da
      // "autorizzazione destinatario" invece di restare vago).
      counterpartyKind: 'trasportatore' | 'destinatario'
      // Etichetta del dato che scade, mostrata come label nel dettaglio del
      // template dedicato `counterparty-expiration`.
      tipoDato: string
    }
  ): Promise<number> {
    if (record.length === 0) {
      return 0
    }

    const oggi = new Date()
    const tenantIds = [...new Set(record.map(r => r.tenantId))]
    // Sistema: utenti di piu' aziende in una sola lettura
    const utenti = await this.sistema.user.findMany({
      where: {
        tenantId: { in: tenantIds },
        role: { in: ['ADMIN', 'OPERATOR'] },
        disabilitatoIl: null,
      },
      include: { tenant: true },
    })

    let notificationsSent = 0

    for (const r of record) {
      // `r.scadenza` è sempre valorizzata (filtro `not: null` nella query dei
      // due chiamanti), quindi `giorniAllaScadenza` non è mai `null`. Stessa
      // `calcolaScadenza` usata sopra per le autorizzazioni impianto e
      // dall'avviso "a scelta" nel form FIR (Task 4).
      const esito = calcolaScadenza(r.scadenza, oggi)
      const giorniAllaScadenza = esito.giorniAllaScadenza as number
      const scaduta = esito.scaduta

      if (!scaduta && !this.NOTIFICATION_INTERVALS.includes(giorniAllaScadenza)) {
        continue
      }

      const giaNotificata = await this.esisteNotificaRecente(
        r.tenantId,
        opts.notificationType,
        r.id,
        opts.relatedEntityType
      )
      if (giaNotificata) {
        this.logger.debug(
          `${opts.relatedEntityType} ${r.identificativo} già notificato negli ultimi ${this.NOTIFICATION_DEDUP_GIORNI} giorni, salto`
        )
        continue
      }

      const dataScadenzaFormattata = r.scadenza.toLocaleDateString('it-IT', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })

      const titolo = scaduta
        ? `Scadenza ${opts.etichetta} ${r.identificativo}`
        : `Promemoria scadenza ${opts.etichetta} ${r.identificativo}`
      const messaggio = scaduta
        ? `L'${opts.etichetta} ${r.identificativo} è scaduta il ${dataScadenzaFormattata}.`
        : `L'${opts.etichetta} ${r.identificativo} scadrà fra ${giorniAllaScadenza} giorni, il ${dataScadenzaFormattata}.`

      const destinatari = utenti.filter(u => u.tenantId === r.tenantId)

      for (const utente of destinatari) {
        // La notifica in applicazione va creata PRIMA e a parte dall'invio
        // email: è il canale che funziona sempre, un guasto SMTP non deve
        // sopprimerlo. Se la creazione stessa fallisce, saltiamo l'utente
        // (nessun avviso possibile) senza tentare l'email.
        try {
          await this.nelContestoAzienda(r.tenantId, () =>
            this.prisma.notification.create({
              data: {
                tenantId: r.tenantId,
                userId: utente.id,
                type: opts.notificationType,
                title: titolo,
                message: messaggio,
                severity: scaduta ? 'ERROR' : 'WARNING',
                relatedEntityId: r.id,
                relatedEntityType: opts.relatedEntityType,
                actionUrl: opts.actionUrl,
                isRead: false,
              },
            })
          )
          notificationsSent++
        } catch (error) {
          this.logger.error(
            `Creazione avviso scadenza ${opts.etichetta} fallita per ${utente.email}`,
            error
          )
          continue
        }

        // Invio email isolato: un guasto SMTP viene solo loggato, la notifica
        // in applicazione creata sopra resta comunque valida.
        try {
          const html = await this.templateService.renderCounterpartyExpiration({
            recipientName: `${utente.firstName} ${utente.lastName}`,
            counterpartyKind: opts.counterpartyKind,
            counterpartyName: r.ragioneSociale,
            tipoDato: opts.tipoDato,
            identificativo: r.identificativo,
            expirationDate: dataScadenzaFormattata,
            isExpired: scaduta,
            daysRemaining: scaduta ? undefined : giorniAllaScadenza,
            // Assoluto: l'email va risolta fuori da WasteFlow. `opts.actionUrl`
            // resta relativo più sotto per la notifica in applicazione.
            counterpartyUrl: this.buildEmailUrl(opts.actionUrl),
          })

          await this.emailService.sendEmail({
            to: utente.email,
            subject: scaduta ? `[WasteFlow] URGENTE: ${titolo}` : `[WasteFlow] ${titolo}`,
            html,
          })

          this.logger.debug(`Avviso scadenza ${opts.etichetta} inviato a ${utente.email}`)
        } catch (error) {
          this.logger.error(
            `Invio email scadenza ${opts.etichetta} fallito per ${utente.email} (notifica in app comunque creata)`,
            error
          )
        }
      }
    }

    return notificationsSent
  }

  /**
   * Controllo giornaliero (11:00) della scadenza del certificato RENTRI per
   * ogni tenant. Senza certificato valido ogni trasmissione all'ente si
   * ferma: è la scadenza più costosa dello scadenzario.
   *
   * Riusa `calcolaGiorniAllaScadenzaCertificato` (stessa logica di lettura
   * del `notAfter` usata dal gauge Prometheus in
   * `RentriCertificatoScadenzaJob`) — non duplica il parsing del certificato.
   */
  @Cron(CronExpression.EVERY_DAY_AT_11AM)
  async checkRentriCertificateExpiration(): Promise<void> {
    this.logger.info('Avvio controllo scadenza certificato RENTRI')

    try {
      // Sistema: scansione di tutte le aziende attive e delle loro credenziali
      const tenantsAttivi = await this.sistema.tenant.findMany({
        where: escludiPiattaforma({ OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO }),
        select: { id: true },
      })

      const credenziali = await this.sistema.rentriCredential.findMany({
        where: { tenantId: { in: tenantsAttivi.map(t => t.id) } },
        select: { tenantId: true, certificatePem: true },
      })

      let notificationsSent = 0

      for (const credenziale of credenziali) {
        const giorniAllaScadenza = calcolaGiorniAllaScadenzaCertificato(credenziale.certificatePem)

        if (giorniAllaScadenza === null) {
          this.logger.warn(
            'Certificato RENTRI non analizzabile: avviso in applicazione (nessuna email)',
            { tenantId: credenziale.tenantId }
          )

          // Il canale email non esiste per questo caso (nessun template
          // dedicato, decisione presa a monte: non se ne inventa uno qui),
          // ma quello in applicazione sì — un certificato illeggibile non
          // deve restare silenzioso solo perché manca l'email. Stessa
          // deduplicazione settimanale degli altri avvisi, ma con
          // `relatedEntityType` DISTINTO ('RentriCredentialIllegibile',
          // non 'RentriCredential'): correzione di revisione (giro 2) — la
          // stessa chiave del ramo "in scadenza" avrebbe fatto sì che una
          // notifica di illeggibilità di oggi sopprimesse un legittimo
          // avviso di scadenza fra due giorni (e viceversa), perché
          // `esisteNotificaRecente` non distingue le due semantiche a parità
          // di `type`+`relatedEntityId`. `relatedEntityId` resta il
          // `tenantId` (è `@db.Uuid`: non vi si può concatenare un
          // suffisso testuale come `${tenantId}:illeggibile`, verrebbe
          // rifiutato dal database), la disambiguazione passa da
          // `relatedEntityType`, che è `@db.VarChar(50)`.
          const giaNotificatoIllegibile = await this.esisteNotificaRecente(
            credenziale.tenantId,
            'CERTIFICATO_RENTRI_IN_SCADENZA',
            credenziale.tenantId,
            'RentriCredentialIllegibile'
          )
          if (giaNotificatoIllegibile) {
            continue
          }

          const utentiDaAvvisare = await this.nelContestoAzienda(credenziale.tenantId, () =>
            this.prisma.user.findMany({
              where: {
                tenantId: credenziale.tenantId,
                role: { in: ['ADMIN', 'OPERATOR'] },
                disabilitatoIl: null,
              },
            })
          )

          for (const utente of utentiDaAvvisare) {
            try {
              await this.nelContestoAzienda(credenziale.tenantId, () =>
                this.prisma.notification.create({
                  data: {
                    tenantId: credenziale.tenantId,
                    userId: utente.id,
                    type: 'CERTIFICATO_RENTRI_IN_SCADENZA',
                    title: 'Certificato RENTRI non leggibile',
                    message:
                      "Il certificato RENTRI configurato non è analizzabile: verificare che sia valido e caricato correttamente. Le trasmissioni verso l'ente potrebbero non funzionare finché non viene corretto.",
                    severity: 'ERROR',
                    relatedEntityId: credenziale.tenantId,
                    relatedEntityType: 'RentriCredentialIllegibile',
                    actionUrl: '/rentri/certificato',
                    isRead: false,
                  },
                })
              )

              notificationsSent++
              this.logger.debug(`Avviso certificato RENTRI non leggibile inviato a ${utente.email}`)
            } catch (error) {
              this.logger.error(
                `Creazione avviso certificato RENTRI non leggibile fallita per ${utente.email}`,
                error
              )
            }
          }

          continue
        }

        const scaduto = giorniAllaScadenza < 0

        // Finché non è scaduto, avvisare solo agli intervalli previsti,
        // esattamente come per le autorizzazioni degli impianti.
        if (!scaduto && !this.NOTIFICATION_INTERVALS.includes(giorniAllaScadenza)) {
          continue
        }

        // Deduplicazione settimanale: stesso criterio del Task 1, entità
        // identificata dal tenant (un solo certificato RENTRI per tenant).
        const giaNotificato = await this.esisteNotificaRecente(
          credenziale.tenantId,
          'CERTIFICATO_RENTRI_IN_SCADENZA',
          credenziale.tenantId,
          'RentriCredential'
        )
        if (giaNotificato) {
          this.logger.debug(
            `Certificato RENTRI del tenant ${credenziale.tenantId} già notificato negli ultimi ${this.NOTIFICATION_DEDUP_GIORNI} giorni, salto`
          )
          continue
        }

        const titolo = scaduto
          ? 'Certificato RENTRI scaduto'
          : 'Promemoria scadenza certificato RENTRI'
        const messaggio = scaduto
          ? "Il certificato RENTRI è scaduto: tutte le trasmissioni all'ente sono ferme finché non viene rinnovato."
          : `Il certificato RENTRI scadrà fra ${giorniAllaScadenza} giorni: le trasmissioni all'ente si fermeranno alla scadenza.`

        const utenti = await this.nelContestoAzienda(credenziale.tenantId, () =>
          this.prisma.user.findMany({
            where: {
              tenantId: credenziale.tenantId,
              role: { in: ['ADMIN', 'OPERATOR'] },
              disabilitatoIl: null,
            },
          })
        )

        for (const utente of utenti) {
          try {
            await this.nelContestoAzienda(credenziale.tenantId, () =>
              this.prisma.notification.create({
                data: {
                  tenantId: credenziale.tenantId,
                  userId: utente.id,
                  type: 'CERTIFICATO_RENTRI_IN_SCADENZA',
                  title: titolo,
                  message: messaggio,
                  severity: scaduto ? 'ERROR' : 'WARNING',
                  relatedEntityId: credenziale.tenantId,
                  relatedEntityType: 'RentriCredential',
                  actionUrl: '/rentri/certificato',
                  isRead: false,
                },
              })
            )

            notificationsSent++
            this.logger.debug(`Avviso scadenza certificato RENTRI inviato a ${utente.email}`)
          } catch (error) {
            this.logger.error(
              `Creazione avviso scadenza certificato RENTRI fallita per ${utente.email}`,
              error
            )
          }
        }
      }

      this.logger.info(
        `Controllo scadenza certificato RENTRI completato: ${notificationsSent} notifiche inviate`
      )
    } catch (error) {
      this.logger.error('Controllo scadenza certificato RENTRI fallito', error)
      segnalaErroreJob('checkRentriCertificateExpiration', error)
    }
  }

  /**
   * Avviso giornaliero (07:00) del termine di trasmissione mensile del registro a RENTRI
   * (eREGI E0): per ogni registro collegato a RENTRI con annotazioni non ancora confermate, da 5
   * giorni prima del termine (fine del mese successivo) e finche' e' superato. Una notifica in
   * applicazione ed una email per utente ADMIN/OPERATOR, al massimo una per utente, registro e giorno
   * di Roma (la dedup settimanale del resto dello scadenzario qui non vale: il promemoria e'
   * quotidiano per scelta). Il termine e' indicativo, la fonte normativa e' secondaria: vedi
   * `scadenza-trasmissione-rentri.ts`.
   *
   * Solo le aziende con il modulo rentri attivo (`ModuliAttiviService`, come il job F2-9).
   */
  @Cron(CronExpression.EVERY_DAY_AT_7AM)
  async checkTermineTrasmissioneRegistro(): Promise<void> {
    this.logger.info('Avvio controllo del termine di trasmissione del registro RENTRI')
    try {
      const adesso = new Date()
      // Sistema: scansione di tutte le aziende con almeno un registro collegato a RENTRI
      const tenants = await this.sistema.tenant.findMany({
        where: escludiPiattaforma({
          AND: [
            { OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO },
            {
              registriRifiuti: {
                some: { identificativoRentri: { not: null }, rentriChiusoIl: null },
              },
            },
          ],
        }),
        select: { id: true, ragioneSociale: true },
      })
      // Solo le aziende col modulo rentri (come il job F2-9): UNA query per tutte, senza N+1.
      // Senza il modulo il pannello per risolvere e' bloccato: l'avviso sarebbe inutile.
      const conModulo = await this.moduli.tenantConModulo(
        tenants.map(t => t.id),
        'rentri'
      )
      let notificheCreate = 0
      for (const tenant of tenants.filter(t => conModulo.has(t.id))) {
        try {
          notificheCreate += await this.avvisaTermineTrasmissioneAzienda(
            tenant.id,
            tenant.ragioneSociale,
            adesso
          )
        } catch (error) {
          this.logger.error(
            `Avviso del termine di trasmissione RENTRI fallito per l'azienda ${tenant.id}, si prosegue`,
            error
          )
          segnalaErroreJob('checkTermineTrasmissioneRegistro', error, { tenantId: tenant.id })
        }
      }
      this.logger.info(
        `Controllo del termine di trasmissione RENTRI completato: ${notificheCreate} notifiche create`
      )
    } catch (error) {
      this.logger.error('Controllo del termine di trasmissione RENTRI fallito', error)
      segnalaErroreJob('checkTermineTrasmissioneRegistro', error)
    }
  }

  /** @returns le notifiche in applicazione create per l'azienda */
  private async avvisaTermineTrasmissioneAzienda(
    tenantId: string,
    ragioneSociale: string,
    adesso: Date
  ): Promise<number> {
    const { registri, piuVecchie } = await this.nelContestoAzienda(tenantId, async () => ({
      registri: await this.prisma.registroRifiuti.findMany({
        where: { tenantId, identificativoRentri: { not: null }, rentriChiusoIl: null },
        select: { id: true, descrizione: true },
      }),
      piuVecchie: await this.prisma.$transaction(
        async tx => await annotazioniPiuVecchieDaTrasmettere(tx, tenantId)
      ),
    }))

    const inizioOggi = inizioGiornoItaliano(giornoItaliano(adesso))
    let utenti: Array<{ id: string; firstName: string; lastName: string; email: string }> | null =
      null
    let create = 0

    for (const registro of registri) {
      const piuVecchia = piuVecchie.get(registro.id)
      if (!piuVecchia) continue
      const scadenza = scadenzaTrasmissione([piuVecchia], adesso)
      if (!scadenza || scadenza.giorniRimanenti > this.TERMINE_TRASMISSIONE_PREAVVISO_GIORNI) {
        continue
      }

      utenti ??= await this.nelContestoAzienda(tenantId, () =>
        this.prisma.user.findMany({
          where: { tenantId, role: { in: ['ADMIN', 'OPERATOR'] }, disabilitatoIl: null },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
      )

      const [anno, mese, giorno] = scadenza.entro.split('-')
      const termine = `${giorno}/${mese}/${anno}`
      const meseAnnotazioni = `${scadenza.mese.slice(5)}/${scadenza.mese.slice(0, 4)}`
      const ritardo = -scadenza.giorniRimanenti
      const titolo = scadenza.scaduta
        ? 'Termine di trasmissione del registro RENTRI superato'
        : 'Promemoria termine di trasmissione del registro RENTRI'
      const messaggio = scadenza.scaduta
        ? `Il termine indicativo del ${termine} per trasmettere a RENTRI le annotazioni di ${meseAnnotazioni} del registro «${registro.descrizione}» è superato: aprire il registro e trasmettere.`
        : `Il termine indicativo per trasmettere a RENTRI le annotazioni di ${meseAnnotazioni} del registro «${registro.descrizione}» è il ${termine} (${scadenza.giorniRimanenti === 0 ? 'scade oggi' : scadenza.giorniRimanenti === 1 ? 'manca 1 giorno' : `mancano ${scadenza.giorniRimanenti} giorni`}).`

      for (const utente of utenti) {
        // Una per utente, registro e giorno: il filtro include SEMPRE il tenant (isolamento) e,
        // per utente, un giro interrotto a meta' non lascia senza avviso chi non l'ha ricevuto.
        const gia = await this.nelContestoAzienda(tenantId, () =>
          this.prisma.notification.findFirst({
            where: {
              tenantId,
              userId: utente.id,
              type: 'TRASMISSIONE_REGISTRO_IN_SCADENZA',
              relatedEntityId: registro.id,
              relatedEntityType: 'RegistroRifiuti',
              createdAt: { gte: inizioOggi },
            },
            select: { id: true },
          })
        )
        if (gia) continue

        // In applicazione PRIMA e a parte dall'email: un guasto SMTP non la sopprime.
        try {
          await this.nelContestoAzienda(tenantId, () =>
            this.prisma.notification.create({
              data: {
                tenantId,
                userId: utente.id,
                type: 'TRASMISSIONE_REGISTRO_IN_SCADENZA',
                title: titolo,
                message: messaggio,
                severity: scadenza.scaduta ? 'ERROR' : 'WARNING',
                relatedEntityId: registro.id,
                relatedEntityType: 'RegistroRifiuti',
                actionUrl: '/registro',
                isRead: false,
              },
            })
          )
          create++
        } catch (error) {
          this.logger.error(
            `Creazione avviso del termine di trasmissione RENTRI fallita per ${utente.email}`,
            error
          )
          continue
        }
        try {
          const html = await this.templateService.renderTermineTrasmissioneRegistro({
            recipientName: `${utente.firstName} ${utente.lastName}`,
            companyName: ragioneSociale,
            registroDescrizione: registro.descrizione,
            meseAnnotazioni,
            termine,
            isExpired: scadenza.scaduta,
            ...(scadenza.scaduta
              ? { daysOverdue: ritardo }
              : { daysRemaining: scadenza.giorniRimanenti }),
            pannelloUrl: this.buildEmailUrl('/registro'),
          })
          await this.emailService.sendEmail({
            to: utente.email,
            subject: `[WasteFlow] ${titolo}`,
            html,
          })
        } catch (error) {
          this.logger.error(
            `Invio email del termine di trasmissione RENTRI fallito per ${utente.email} (notifica in app comunque creata)`,
            error
          )
        }
      }
    }
    return create
  }

  /**
   * Cleanup old read notifications weekly (Sundays at midnight)
   */
  @Cron(CronExpression.EVERY_WEEK)
  async cleanupOldNotifications(): Promise<void> {
    this.logger.info('Starting notification cleanup')

    try {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

      // Sistema: pulizia delle notifiche vecchie di tutte le aziende in un colpo solo
      const result = await this.sistema.notification.deleteMany({
        where: {
          createdAt: {
            lt: thirtyDaysAgo,
          },
          isRead: true,
        },
      })

      this.logger.info(`Cleaned up ${result.count} old notifications`)
    } catch (error) {
      this.logger.error('Failed to cleanup old notifications', error)
      segnalaErroreJob('cleanupOldNotifications', error)
    }
  }

  /**
   * Costruisce un URL assoluto per un link dentro un'email, a partire da un
   * percorso relativo dell'app (es. `/trasportatori`). Correzione di
   * revisione (rilievo importante): un percorso relativo dentro un
   * messaggio di posta non è risolvibile da nessun client — a differenza
   * della notifica in applicazione, dove il percorso relativo resta
   * corretto così com'è e NON va fatto passare da qui. Stesso fallback già
   * usato per `mudUrl` in `checkMudDeadlines`.
   */
  private buildEmailUrl(path: string): string {
    return `${process.env.PUBLIC_URL || 'https://wasteflow.app'}${path}`
  }

  /**
   * Vero se esiste già, per lo stesso tenant, lo stesso tipo e la stessa
   * entità (`relatedEntityId` + `relatedEntityType`), una notifica creata
   * negli ultimi `NOTIFICATION_DEDUP_GIORNI` giorni. Usata per non ripetere
   * ogni giorno lo stesso avviso di scadenza (autorizzazioni impianto,
   * certificato RENTRI): una notifica settimanale resta letta, una
   * quotidiana identica no.
   *
   * `tenantId` è OBBLIGATORIO nel filtro (regola di isolamento del
   * progetto: ogni query filtra per tenant, il tenant è l'azienda). Senza
   * di esso una notifica di un ALTRO tenant sulla stessa entità
   * sopprimerebbe l'avviso dovuto a questo tenant — non un eccesso di
   * lettura, ma un avviso mancato.
   *
   * Il confronto `createdAt: { gte: sogliaDedup }` include il limite: una
   * notifica creata esattamente `NOTIFICATION_DEDUP_GIORNI` giorni fa conta
   * ancora come "recente" e blocca la creazione di una nuova — la finestra
   * di deduplicazione è quindi di 7 giorni pieni, non di "più di 7 giorni".
   */
  private async esisteNotificaRecente(
    tenantId: string,
    type:
      | 'AUTORIZZAZIONE_IN_SCADENZA'
      | 'CERTIFICATO_RENTRI_IN_SCADENZA'
      | 'TRASPORTATORE_ISCRIZIONE_IN_SCADENZA'
      | 'DESTINATARIO_AUTORIZZAZIONE_IN_SCADENZA',
    relatedEntityId: string,
    relatedEntityType: string
  ): Promise<boolean> {
    const sogliaDedup = new Date()
    sogliaDedup.setDate(sogliaDedup.getDate() - this.NOTIFICATION_DEDUP_GIORNI)

    const notificaRecente = await this.nelContestoAzienda(tenantId, () =>
      this.prisma.notification.findFirst({
        where: {
          tenantId,
          type,
          relatedEntityId,
          relatedEntityType,
          createdAt: { gte: sogliaDedup },
        },
      })
    )

    return notificaRecente !== null
  }
}
