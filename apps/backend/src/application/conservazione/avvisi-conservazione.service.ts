// Avvisi della conservazione a norma di UNA azienda (C9, piano §4.9). Li chiama `ConservazioneAvvisiJob` ogni ora.
//
// Tre famiglie di avvisi in-app agli ADMIN (tipi nuovi di `notification_type`):
//   1. per pacchetto (`CONSERVAZIONE_VERSAMENTO_FALLITO`), una notifica per pacchetto E PER MOTIVO: `ERRORE_VERSAMENTO`,
//      `RIFIUTATO`, `INCERTO` da oltre un'ora, `CONSERVATO` con rapporto non corrispondente, `VERSATO` senza rapporto da
//      oltre 48 ore. La deduplica e' PERSISTENTE: l'evento `NOTIFICATO` (codice = motivo) scritto nella stessa transazione
//      delle notifiche (le notifiche scadono dopo 30 giorni, gli eventi no);
//   2. registro in scadenza (`CONSERVAZIONE_IN_SCADENZA`): a 30 giorni dalla `scadenza_versamento` con pacchetti
//      dell'anno non ancora `CONSERVATO`, una volta per registro e anno (evento `NOTIFICATO` / `IN_SCADENZA` su uno dei
//      pacchetti del gruppo);
//      Quarto motivo, a parte (G10): `FATTURA_SOSTITUITA_DA_SDI`, sul pacchetto NUOVO di una fattura conservata come
//      «emessa a mano» (canale ESTERNO, VERSATA o CONSERVATA) e poi passata dallo SDI: la versione con canale SDI
//      sostituisce la precedente e l'ADMIN lo sa. Una sola volta per pacchetto (evento `NOTIFICATO`), indipendente
//      dall'esito della versione nuova, che puo' dare i suoi avvisi con gli altri motivi;
//      Decisione (G10): dopo la sostituzione il pacchetto ESTERNO sostituito ha una versione successiva e non genera piu' gli
//      avvisi per pacchetto (RIFIUTATO, rapporto non corrispondente, VERSATO senza rapporto): il capitolo e' chiuso e la
//      versione corrente e' quella SDI, che li da' da se'. L'avviso `FATTURA_SOSTITUITA_DA_SDI` rimanda alla cronologia
//      del pacchetto sostituito, che resta consultabile (e con il suo rapporto) nel dettaglio. Quinto avviso, aggregato per
//      azienda: `FATTURA_SENZA_PACCHETTO` (una notifica viva, soglia `SOGLIA_FATTURA_SENZA_PACCHETTO_GIORNI`).
//   3. documenti ESCLUSI dalla preparazione (`METADATO_MANCANTE`, `FIR_SENZA_XFIR`, `CLASSE_NON_CONFIGURATA`), che
//      altrimenti restano solo nel risultato di un giro di preparazione.
//
// Regole trasversali (piano, «Vincoli trasversali»):
//   - `ANNULLATO` non e' un guasto: fuori da tutto; `DA_VERSARE` e `IN_VERSAMENTO` sono lavoro in corso (la sonda di
//     salute guarda gli `IN_VERSAMENTO` fermi, qui no);
//   - contano SOLO i pacchetti dell'ambiente CORRENTE della configurazione (invariante: quelli dell'altro ambiente non
//     vanno piu' avanti e non sono un problema);
//   - un `RIFIUTATO` o `ERRORE_VERSAMENTO` gia' sostituito da una versione nuova («Riprova») non e' piu' un problema;
//   - nei testi solo tipo, versione, codici tecnici e conteggi: mai chiavi naturali, nomi, partite IVA o contenuti.
//
// Esclusioni della preparazione. Non si ricalcolano dalle sorgenti: il job di preparazione (C6) salva in Redis, per
// azienda, i conteggi per motivo del proprio giro (`EsitoPreparazione.saltati`, C5) e qui si leggono
// (`EsclusioniConservazioneStore`, con scadenza: senza un giro recente non si avvisa e non si chiude nulla). Regole:
//   - si avvisa solo quando un conteggio SALE rispetto all'ultimo avvisato, o compare un motivo nuovo;
//   - c'e' UNA notifica viva per ADMIN e motivo: l'avviso nuovo sostituisce il vecchio; se il conteggio scende il testo
//     vivo si aggiorna senza riavvisare; a zero la notifica si chiude;
//   - il «gia' avvisato a quota N» sta in Redis, non nella notifica: se gli ADMIN la cancellano non torna ogni ora;
//   - `FIR_SENZA_XFIR` ha una tolleranza di 48 ore (il download dell'xFIR e' asincrono e best effort): il conteggio del
//     giro e' solo il cancello, il numero che si avvisa e' ricontato qui con la tolleranza (una COUNT leggera, nessuna
//     lettura di byte), sull'emissione del FIR (`submitted_at`), non su `updated_at` (v. `firSenzaXfirOltreTolleranza`);
//   - `SHA_NON_CORRISPONDE` e' un segnale di manomissione della sorgente e avvisa come gli altri.
// Severita: ERROR per versamento non riuscito e rifiutato, WARNING per il resto (incerto, rapporto in ritardo o non
// corrispondente, scadenza del registro, esclusioni). L'escalation email esistente (`NotificationEscalationService`) NON
// inoltra i due tipi `CONSERVAZIONE_*` (filtro per tipo nel suo servizio): gli avvisi sono gia' indirizzati a tutti gli
// ADMIN e k copie darebbero k^2 email. Resta da fare, prima dell'accensione (piano §6), un'email riepilogativa al giorno
// per azienda: un obbligo con termine non puo' dipendere da chi apre l'app.
// Un pacchetto che rientra in uno stato gia' avvisato (per esempio INCERTO dopo un NON_TROVATO) non si riavvisa: la
// deduplica e' per (pacchetto, motivo). Destinatari: ADMIN e SUPER_ADMIN dell'azienda, come per gli avvisi SDI.
import { Injectable, Logger } from '@nestjs/common'
import { TenantContext } from '../../core/context/tenant-context'
import { giornoItaliano } from '../../core/time/anno-italiano'
import type { TipoDocumentoConservazione } from '../../domain/conservazione/codici'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  MOTIVI_ESCLUSIONE,
  EsclusioniConservazioneStore,
  type ConteggiEsclusioni,
  type MotivoEsclusione,
} from './esclusioni-conservazione.store'
import { giorno, type Tx } from './sorgenti/sorgente'
import { STATI_FORMULARIO_FINALI } from './sorgenti/sorgente-fir'

/** `INCERTO` da cosi' tanto: serve una persona. */
export const SOGLIA_INCERTO_MS = 3_600_000
/** `VERSATO` da cosi' tanto senza rapporto: serve una persona. */
export const SOGLIA_SENZA_RAPPORTO_MS = 48 * 3_600_000
/** Preavviso della scadenza del versamento del registro. */
export const PREAVVISO_SCADENZA_GIORNI = 30
/**
 * Una fattura il cui pacchetto «emessa a mano» e' stato annullato perche' e' passata dallo SDI (G10) e che dopo cosi'
 * tanti giorni non ha ancora un pacchetto nuovo (SDI scartato o mai definitivo) va guardata da una persona. Trenta giorni:
 * per la PA l'esito del committente puo' arrivare fino a 15 giorni dopo la consegna e poi serve la decorrenza dei termini,
 * quindi una soglia piu' bassa avviserebbe fatture ancora in corso; resta comunque ben dentro la scadenza di versamento
 * (circa tre mesi dopo il termine della dichiarazione).
 */
export const SOGLIA_FATTURA_SENZA_PACCHETTO_GIORNI = 30
const LIMITE_PER_GIRO = 100
const GIORNO_MS = 86_400_000
/** Un FIR finale senza xFIR conta come buco solo dopo questo tempo (il download dell'xFIR e' asincrono). */
export const TOLLERANZA_FIR_SENZA_XFIR_MS = 48 * 3_600_000
const URL_LISTA = '/conservazione/pacchetti'
const URL_CONFIGURAZIONE = '/conservazione/configurazione'

export interface EsitoGiroAvvisi {
  /** Pacchetti per cui e' partito un avviso (non le notifiche: una per ADMIN). */
  avvisiPacchetto: number
  /** Gruppi registro+anno avvisati. */
  avvisiScadenza: number
  /** Motivi di esclusione avvisati (al piu' tre). */
  avvisiEsclusioni: number
}

type MotivoPacchetto =
  | 'ERRORE_VERSAMENTO'
  | 'RIFIUTATO'
  | 'INCERTO'
  | 'RAPPORTO_NON_CORRISPONDENTE'
  | 'VERSATO_SENZA_RAPPORTO'

interface RigaPacchettoDaAvvisare {
  id: string
  tipo: TipoDocumentoConservazione
  versione: number
  errore: string | null
  motivo: MotivoPacchetto
}

interface RigaScadenza {
  registro_id: string
  anno: number
  scadenza: Date
  pacchetto_id: string
  aperti: number
}

const ETICHETTA_TIPO: Record<TipoDocumentoConservazione, string> = {
  REGISTRO: 'registro',
  FIR: 'FIR',
  FATTURA: 'fattura',
}

/** Il codice arriva dal conservatore: nel testo entra solo se ha la forma di un codice tecnico. */
function codice(errore: string | null): string {
  return errore && /^[A-Za-z0-9_.-]{1,50}$/.test(errore) ? ` (codice ${errore})` : ''
}

const TESTI_PACCHETTO: Record<
  MotivoPacchetto,
  { titolo: string; gravita: 'WARNING' | 'ERROR'; frase: (p: RigaPacchettoDaAvvisare) => string }
> = {
  ERRORE_VERSAMENTO: {
    titolo: 'Conservazione: versamento non riuscito',
    gravita: 'ERROR',
    frase: p =>
      `Il pacchetto ${ETICHETTA_TIPO[p.tipo]} (versione ${p.versione}) non è stato versato${codice(p.errore)}: i tentativi sono finiti o la sorgente risulta alterata. Apri il pacchetto per leggere la cronologia e valuta «Riprova».`,
  },
  RIFIUTATO: {
    titolo: 'Conservazione: pacchetto rifiutato dal conservatore',
    gravita: 'ERROR',
    frase: p =>
      `Il conservatore ha rifiutato il pacchetto ${ETICHETTA_TIPO[p.tipo]} (versione ${p.versione})${codice(p.errore)}. Apri il pacchetto per leggere il motivo e valuta «Riprova».`,
  },
  INCERTO: {
    titolo: 'Conservazione: esito del versamento incerto',
    gravita: 'WARNING',
    frase: p =>
      `Non è noto se il conservatore abbia ricevuto il pacchetto ${ETICHETTA_TIPO[p.tipo]} (versione ${p.versione}): l'esito è incerto da oltre un'ora. Il sistema continua a cercarlo; se non si risolve apri il pacchetto.`,
  },
  RAPPORTO_NON_CORRISPONDENTE: {
    titolo: 'Conservazione: rapporto di versamento non corrispondente',
    gravita: 'WARNING',
    frase: p =>
      `Il rapporto del conservatore per il pacchetto ${ETICHETTA_TIPO[p.tipo]} (versione ${p.versione}) non corrisponde alle impronte inviate. Il pacchetto è conservato ma va verificato dal responsabile della conservazione.`,
  },
  VERSATO_SENZA_RAPPORTO: {
    titolo: 'Conservazione: rapporto di versamento in ritardo',
    gravita: 'WARNING',
    frase: p =>
      `Il pacchetto ${ETICHETTA_TIPO[p.tipo]} (versione ${p.versione}) è stato versato da oltre 48 ore ma il conservatore non ha ancora emesso il rapporto di versamento. Controlla lo stato presso il conservatore.`,
  },
}

const TESTO_FATTURA_SOSTITUITA = {
  titolo: 'Conservazione: fattura sostituita dalla versione con canale SDI',
  frase: (versione: number) =>
    `Una fattura conservata come «emessa a mano» è poi passata dallo SDI: la versione ${versione} del pacchetto, con il canale SDI e le notifiche, sostituisce la precedente. Il pacchetto precedente resta conservato com'è. Apri il pacchetto per controllare la cronologia.`,
}

const TITOLO_ESCLUSIONE: Record<MotivoEsclusione, string> = {
  METADATO_MANCANTE: 'Conservazione: documenti esclusi per metadati mancanti',
  FIR_SENZA_XFIR: 'Conservazione: formulari senza xFIR',
  CLASSE_NON_CONFIGURATA: 'Conservazione: classe documentale non configurata',
  SHA_NON_CORRISPONDE: 'Conservazione: sorgenti non corrispondenti alle impronte',
}

const URL_ESCLUSIONE: Record<MotivoEsclusione, string> = {
  METADATO_MANCANTE: URL_LISTA,
  FIR_SENZA_XFIR: URL_LISTA,
  CLASSE_NON_CONFIGURATA: URL_CONFIGURAZIONE,
  SHA_NON_CORRISPONDE: URL_LISTA,
}

/** Il testo comincia sempre col conteggio. */
function messaggioEsclusione(motivo: MotivoEsclusione, n: number): string {
  switch (motivo) {
    case 'METADATO_MANCANTE':
      return `${n} documenti non sono stati preparati per la conservazione perché manca un metadato obbligatorio. Finché il dato manca non saranno versati: controlla i dati dei documenti.`
    case 'FIR_SENZA_XFIR':
      return `${n} formulari in stato finale da oltre 48 ore non hanno ancora un xFIR dell'ente da conservare. Un formulario senza xFIR non entra in conservazione: verifica lo scarico dei formulari da RENTRI.`
    case 'CLASSE_NON_CONFIGURATA':
      return `${n} tipi di documento attivi non hanno la classe documentale configurata: finché manca, nessun documento di quel tipo viene preparato. Completa la configurazione.`
    case 'SHA_NON_CORRISPONDE':
      return `${n} documenti sorgente non corrispondono più all'impronta registrata e sono stati esclusi dalla conservazione. È un possibile segnale di alterazione: avvisa il responsabile della conservazione e verifica la sorgente.`
  }
}

/** `Date` (colonna `date`) -> `GG/MM/AAAA`. */
function formattaGiorno(d: Date): string {
  const [a, m, g] = giorno(new Date(d)).split('-')
  return `${g}/${m}/${a}`
}

interface StatoEsclusioni {
  conteggi: ConteggiEsclusioni
  avvisati: ReadonlyMap<MotivoEsclusione, number | null>
}

interface OperazioneMarcatore {
  motivo: MotivoEsclusione
  conteggio: number | null
}

@Injectable()
export class AvvisiConservazioneService {
  private readonly logger = new Logger(AvvisiConservazioneService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly esclusioni: EsclusioniConservazioneStore
  ) {}

  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroAvvisi> {
    const nullo: EsitoGiroAvvisi = { avvisiPacchetto: 0, avvisiScadenza: 0, avvisiEsclusioni: 0 }
    // I conteggi dell'ultimo giro di preparazione stanno in Redis: si leggono prima e fuori dalla transazione.
    // Redis giu = niente avvisi di esclusione (ne' chiusure), ma gli altri avvisi non ne hanno bisogno e partono.
    const stato = await this.leggiStatoEsclusioni(tenantId)
    const marcatori: OperazioneMarcatore[] = []
    const esito = await TenantContext.run({ tenantId }, async () => {
      return await this.prisma.$transaction(
        async tx => {
          // Un solo giro alla volta per azienda (anche fra processi): la deduplica legge e poi scrive.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`conservazione_avvisi:${tenantId}`}, 0))`
          const [config] = await tx.$queryRaw<{ ambiente: string; data_inizio: Date | null }[]>`
            SELECT ambiente, data_inizio FROM configurazioni_conservazione WHERE tenant_id = ${tenantId}::uuid`
          if (!config) return nullo
          const admin = await tx.user.findMany({
            where: { tenantId, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
            select: { id: true },
          })
          if (admin.length === 0) {
            this.logger.warn(
              `Avvisi conservazione azienda ${tenantId}: nessun ADMIN a cui scrivere`
            )
            return nullo
          }
          const ids = admin.map(a => a.id)
          return {
            avvisiPacchetto: await this.avvisiPacchetto(tx, tenantId, config.ambiente, ids, ora),
            avvisiScadenza: await this.avvisiScadenza(tx, tenantId, config.ambiente, ids, ora),
            avvisiEsclusioni: await this.avvisiEsclusioni(
              tx,
              tenantId,
              ids,
              ora,
              config.data_inizio,
              stato,
              marcatori
            ),
          }
        },
        { timeout: 60_000, maxWait: 30_000 }
      )
    })
    // I marcatori «gia' avvisato» si scrivono solo a transazione confermata: se fallisce, il giro dopo riprova.
    for (const m of marcatori) {
      try {
        await this.esclusioni.scriviAvvisato(tenantId, m.motivo, m.conteggio)
      } catch (errore: unknown) {
        this.logger.warn(
          `Marcatore degli avvisi di esclusione non scritto per l'azienda ${tenantId}: ${errore instanceof Error ? errore.message : 'errore'}`
        )
      }
    }
    return esito
  }

  /** Conteggi dell'ultimo giro di preparazione e marcatori «gia' avvisato». `null` se Redis non risponde. */
  private async leggiStatoEsclusioni(tenantId: string): Promise<StatoEsclusioni | null> {
    try {
      const conteggi = await this.esclusioni.leggi(tenantId)
      if (conteggi === null) return null
      const avvisati = new Map<MotivoEsclusione, number | null>()
      for (const motivo of MOTIVI_ESCLUSIONE)
        avvisati.set(motivo, await this.esclusioni.leggiAvvisato(tenantId, motivo))
      return { conteggi, avvisati }
    } catch (errore: unknown) {
      this.logger.warn(
        `Conteggi delle esclusioni non leggibili per l'azienda ${tenantId}: ${errore instanceof Error ? errore.message : 'errore'}`
      )
      return null
    }
  }

  // ---- 1. per pacchetto ---------------------------------------------------------------------------------------

  private async avvisiPacchetto(
    tx: Tx,
    tenantId: string,
    ambiente: string,
    admin: readonly string[],
    ora: Date
  ): Promise<number> {
    const sogliaIncerto = new Date(ora.getTime() - SOGLIA_INCERTO_MS)
    const sogliaSenzaRapporto = new Date(ora.getTime() - SOGLIA_SENZA_RAPPORTO_MS)
    // «Da quanto» e' l'istante dell'ULTIMO evento di ingresso nello stato corrente (tabella eventi, a solo
    // inserimento), non `updated_at`: la riconciliazione tocca le righe VERSATO e INCERTO a ogni giro senza cambiare
    // stato. Senza evento (dati antichi o scritti a mano) si ricade su `created_at`.
    const righe = await tx.$queryRaw<RigaPacchettoDaAvvisare[]>`
      SELECT x.id, x.tipo, x.versione, x.errore, x.motivo
      FROM (
        SELECT p.id::text AS id, p.tipo_documento::text AS tipo, p.versione, p.ultimo_errore_codice AS errore,
               COALESCE(ev.ingresso, p.created_at) AS ingresso, p.tenant_id,
               CASE
                 WHEN p.stato = 'ERRORE_VERSAMENTO' THEN 'ERRORE_VERSAMENTO'
                 WHEN p.stato = 'RIFIUTATO' THEN 'RIFIUTATO'
                 WHEN p.stato = 'INCERTO' AND COALESCE(ev.ingresso, p.created_at) < ${sogliaIncerto}::timestamptz THEN 'INCERTO'
                 WHEN p.stato = 'CONSERVATO' AND p.rapporto_corrisponde = false THEN 'RAPPORTO_NON_CORRISPONDENTE'
                 WHEN p.stato = 'VERSATO' AND COALESCE(ev.ingresso, p.created_at) < ${sogliaSenzaRapporto}::timestamptz THEN 'VERSATO_SENZA_RAPPORTO'
               END AS motivo
        FROM pacchetti_conservazione p
        LEFT JOIN LATERAL (
          SELECT e.creato_il AS ingresso
          FROM eventi_pacchetto_conservazione e
          WHERE e.tenant_id = p.tenant_id AND e.pacchetto_id = p.id AND e.stato_a = p.stato
          ORDER BY e.ordine DESC LIMIT 1
        ) ev ON true
        WHERE p.tenant_id = ${tenantId}::uuid
          AND p.ambiente = ${ambiente}
          AND p.stato <> 'ANNULLATO'
          -- Una versione piu' nuova della stessa catena chiude il capitolo.
          AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                          WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)
      ) x
      WHERE x.motivo IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM eventi_pacchetto_conservazione e
                        WHERE e.tenant_id = x.tenant_id AND e.pacchetto_id = x.id::uuid
                          AND e.tipo = 'NOTIFICATO' AND e.codice = x.motivo)
      ORDER BY x.ingresso, x.id
      LIMIT ${LIMITE_PER_GIRO}::int`
    for (const p of righe) {
      const testo = TESTI_PACCHETTO[p.motivo]
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice)
        VALUES (${tenantId}::uuid, ${p.id}::uuid, 'NOTIFICATO', ${p.motivo})`
      await this.notifica(tx, tenantId, admin, {
        type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
        title: testo.titolo,
        message: testo.frase(p),
        severity: testo.gravita,
        relatedEntityId: p.id,
        relatedEntityType: 'PacchettoConservazione',
        actionUrl: `${URL_LISTA}/${p.id}`,
      })
    }
    return (
      righe.length +
      (await this.avvisiFatturaSostituita(tx, tenantId, ambiente, admin)) +
      (await this.avvisoFattureSenzaPacchetto(tx, tenantId, ambiente, admin, ora))
    )
  }

  /**
   * G10: fatture il cui ultimo pacchetto e' un ESTERNO annullato per `SORGENTE_SUPERATA` (la fattura e' passata dallo SDI)
   * senza versione successiva da oltre `SOGLIA_FATTURA_SENZA_PACCHETTO_GIORNI`: la fattura non e' piu' in conservazione.
   * UNA sola notifica viva per ADMIN, col conteggio e senza dati (niente numeri, nomi o chiavi). Un pacchetto si segnala
   * una volta sola (evento `NOTIFICATO`, persistente); l'avviso vivo si sostituisce quando ne compare uno nuovo, si
   * aggiorna se il conteggio scende e si chiude a zero (le fatture tornate in conservazione).
   */
  private async avvisoFattureSenzaPacchetto(
    tx: Tx,
    tenantId: string,
    ambiente: string,
    admin: readonly string[],
    ora: Date
  ): Promise<number> {
    const soglia = new Date(ora.getTime() - SOGLIA_FATTURA_SENZA_PACCHETTO_GIORNI * GIORNO_MS)
    const aperte = await tx.$queryRaw<{ id: string; avvisato: boolean }[]>`
      SELECT p.id::text AS id,
             EXISTS (SELECT 1 FROM eventi_pacchetto_conservazione e
                     WHERE e.tenant_id = p.tenant_id AND e.pacchetto_id = p.id
                       AND e.tipo = 'NOTIFICATO' AND e.codice = 'FATTURA_SENZA_PACCHETTO') AS avvisato
      FROM pacchetti_conservazione p
      WHERE p.tenant_id = ${tenantId}::uuid AND p.ambiente = ${ambiente}
        AND p.tipo_documento = 'FATTURA' AND p.stato = 'ANNULLATO' AND p.motivo_annullamento = 'SORGENTE_SUPERATA'
        AND EXISTS (SELECT 1 FROM documenti_pacchetto_conservazione d
                    WHERE d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id
                      AND d.sorgente_tabella = 'documenti_fattura' AND d.metadati ->> 'canale' = 'ESTERNO'
                      -- Una fattura annullata (storno dopo lo scarto) non va piu' in conservazione: non e' un buco.
                      AND NOT EXISTS (SELECT 1 FROM documenti_fattura f
                                      WHERE f.tenant_id = d.tenant_id AND f.id = d.sorgente_id
                                        AND f.stato::text = 'ANNULLATO'))
        AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                        WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)
        AND COALESCE((SELECT max(e.creato_il) FROM eventi_pacchetto_conservazione e
                      WHERE e.tenant_id = p.tenant_id AND e.pacchetto_id = p.id AND e.tipo = 'ANNULLATO'),
                     p.updated_at) < ${soglia}::timestamptz
      ORDER BY p.created_at, p.id`
    const viva = {
      tenantId,
      type: 'CONSERVAZIONE_VERSAMENTO_FALLITO' as const,
      relatedEntityType: 'ConservazioneFatturaSenzaPacchetto',
    }
    const testo = (n: number) =>
      `${n} ${n === 1 ? 'fattura conservata come «emessa a mano» è passata dallo SDI ma non ha' : 'fatture conservate come «emesse a mano» sono passate dallo SDI ma non hanno'} ancora un pacchetto di conservazione: l'esito dello SDI non è definitivo (scartata o in sospeso) da oltre ${SOGLIA_FATTURA_SENZA_PACCHETTO_GIORNI} giorni. Controlla le trasmissioni SDI: finché non hanno esito definitivo la fattura non è in conservazione.`
    if (aperte.length === 0) {
      await tx.notification.deleteMany({ where: viva })
      return 0
    }
    const nuove = aperte.filter(a => !a.avvisato)
    if (nuove.length === 0) {
      await tx.notification.updateMany({ where: viva, data: { message: testo(aperte.length) } })
      return 0
    }
    for (const n of nuove) {
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice)
        VALUES (${tenantId}::uuid, ${n.id}::uuid, 'NOTIFICATO', 'FATTURA_SENZA_PACCHETTO')`
    }
    // Una sola notifica viva per ADMIN: la nuova sostituisce la vecchia.
    await tx.notification.deleteMany({ where: viva })
    await this.notifica(tx, tenantId, admin, {
      type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
      title: 'Conservazione: fatture passate dallo SDI senza pacchetto',
      message: testo(aperte.length),
      severity: 'WARNING',
      relatedEntityId: null,
      relatedEntityType: 'ConservazioneFatturaSenzaPacchetto',
      actionUrl: URL_LISTA,
    })
    return nuove.length
  }

  /**
   * G10: un avviso per ogni pacchetto che sostituisce una fattura `VERSATA` o `CONSERVATA` marcata come sostituita
   * (conservata come «emessa a mano» e poi passata dallo SDI). Separato dagli altri motivi perche' non e' un guasto e non
   * deve nascondere l'esito della versione nuova: la deduplica e' sullo stesso evento `NOTIFICATO`, con il suo codice.
   */
  private async avvisiFatturaSostituita(
    tx: Tx,
    tenantId: string,
    ambiente: string,
    admin: readonly string[]
  ): Promise<number> {
    const righe = await tx.$queryRaw<{ id: string; versione: number }[]>`
      SELECT p.id::text AS id, p.versione
      FROM pacchetti_conservazione p
      JOIN pacchetti_conservazione prec
        ON prec.tenant_id = p.tenant_id AND prec.id = p.sostituisce_id AND prec.sostituito_il IS NOT NULL
      WHERE p.tenant_id = ${tenantId}::uuid AND p.ambiente = ${ambiente}
        AND p.tipo_documento = 'FATTURA' AND p.stato <> 'ANNULLATO'
        AND NOT EXISTS (SELECT 1 FROM eventi_pacchetto_conservazione e
                        WHERE e.tenant_id = p.tenant_id AND e.pacchetto_id = p.id
                          AND e.tipo = 'NOTIFICATO' AND e.codice = 'FATTURA_SOSTITUITA_DA_SDI')
      ORDER BY p.created_at, p.id
      LIMIT ${LIMITE_PER_GIRO}::int`
    for (const p of righe) {
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice)
        VALUES (${tenantId}::uuid, ${p.id}::uuid, 'NOTIFICATO', 'FATTURA_SOSTITUITA_DA_SDI')`
      await this.notifica(tx, tenantId, admin, {
        type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
        title: TESTO_FATTURA_SOSTITUITA.titolo,
        message: TESTO_FATTURA_SOSTITUITA.frase(p.versione),
        severity: 'WARNING',
        relatedEntityId: p.id,
        relatedEntityType: 'PacchettoConservazione',
        actionUrl: `${URL_LISTA}/${p.id}`,
      })
    }
    return righe.length
  }

  // ---- 2. registro in scadenza --------------------------------------------------------------------------------

  private async avvisiScadenza(
    tx: Tx,
    tenantId: string,
    ambiente: string,
    admin: readonly string[],
    ora: Date
  ): Promise<number> {
    // Il preavviso conta sul giorno di calendario di Roma (la scadenza e' una data italiana).
    const limite = giornoItaliano(new Date(ora.getTime() + PREAVVISO_SCADENZA_GIORNI * GIORNO_MS))
    // Un gruppo = registro + anno dell'esportazione. «Aperto» = ultimo della catena, ne' CONSERVATO ne' ANNULLATO.
    // Avvisa se almeno uno aperto ha la scadenza entro il preavviso e NESSUN pacchetto del gruppo (annullati
    // compresi) ha gia' l'evento di avviso.
    const gruppi = await tx.$queryRaw<RigaScadenza[]>`
      WITH pacchetti AS (
        SELECT p.id, p.created_at, e.registro_id, e.anno, p.scadenza_versamento,
               (p.stato NOT IN ('CONSERVATO', 'ANNULLATO')
                AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                                WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)) AS aperto,
               EXISTS (SELECT 1 FROM eventi_pacchetto_conservazione v
                       WHERE v.tenant_id = p.tenant_id AND v.pacchetto_id = p.id
                         AND v.tipo = 'NOTIFICATO' AND v.codice = 'IN_SCADENZA') AS avvisato
        FROM pacchetti_conservazione p
        JOIN documenti_pacchetto_conservazione d
          ON d.tenant_id = p.tenant_id AND d.pacchetto_id = p.id
         AND d.sorgente_tabella = 'esportazioni_registro_rentri'
        JOIN esportazioni_registro_rentri e ON e.tenant_id = d.tenant_id AND e.id = d.sorgente_id
        WHERE p.tenant_id = ${tenantId}::uuid
          AND p.ambiente = ${ambiente}
          AND p.tipo_documento = 'REGISTRO'
      )
      SELECT registro_id::text AS registro_id, anno::int AS anno,
             min(scadenza_versamento) FILTER (WHERE aperto) AS scadenza,
             (array_agg(id ORDER BY created_at, id) FILTER (WHERE aperto))[1]::text AS pacchetto_id,
             (count(*) FILTER (WHERE aperto))::int AS aperti
      FROM pacchetti
      GROUP BY registro_id, anno
      HAVING bool_or(aperto AND scadenza_versamento <= ${limite}::date)
         AND NOT bool_or(avvisato)
      ORDER BY registro_id, anno
      LIMIT ${LIMITE_PER_GIRO}::int`
    for (const g of gruppi) {
      await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, codice)
        VALUES (${tenantId}::uuid, ${g.pacchetto_id}::uuid, 'NOTIFICATO', 'IN_SCADENZA')`
      await this.notifica(tx, tenantId, admin, {
        type: 'CONSERVAZIONE_IN_SCADENZA',
        title: `Registro: versamento in conservazione in scadenza (anno ${g.anno})`,
        message: `Il versamento in conservazione del registro dell'anno ${g.anno} scade il ${formattaGiorno(g.scadenza)} e ${g.aperti === 1 ? 'resta 1 pacchetto non ancora conservato' : `restano ${g.aperti} pacchetti non ancora conservati`}. Apri la conservazione e controlla lo stato dei versamenti.`,
        severity: 'WARNING',
        relatedEntityId: g.registro_id,
        relatedEntityType: 'RegistroRentri',
        actionUrl: URL_LISTA,
      })
    }
    return gruppi.length
  }

  // ---- 3. esclusioni della preparazione -----------------------------------------------------------------------

  /**
   * FIR in stato finale senza nessun xFIR versabile, emessi da oltre 48 ore (tolleranza sul download asincrono).
   * L'orologio della tolleranza e' `submitted_at` (ripiego `created_at`): fisso, nessun processo lo riscrive. NON
   * `updated_at`: `@updatedAt` lo riscrive a ogni update, e la riconciliazione RENTRI tocca ogni FIR SYNCED ogni
   * poche ore (anche i finali), quindi la soglia non scatterebbe mai. Non esiste un timestamp di ingresso nello stato
   * finale; il download dell'xFIR parte subito al passaggio a finale, quindi i soli falsi positivi sono i FIR
   * diventati finali da pochi minuti ed emessi da piu' di 48 ore, e li filtra gia' il conteggio del giro (cancello).
   * Stessa selezione di `SorgenteFir.elenca` (stati finali, dalla `data_inizio`), una COUNT senza lettura di byte.
   */
  private async firSenzaXfirOltreTolleranza(
    tx: Tx,
    tenantId: string,
    dataInizio: Date,
    ora: Date
  ): Promise<number> {
    const finali = [...STATI_FORMULARIO_FINALI]
    const soglia = new Date(ora.getTime() - TOLLERANZA_FIR_SENZA_XFIR_MS)
    const [r] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM firs f
      WHERE f.tenant_id = ${tenantId}::uuid
        AND f.rentri_stato_formulario::text = ANY(${finali}::text[])
        AND COALESCE(f.submitted_at, f.created_at) >= (${giornoItaliano(dataInizio)}::date)::timestamp AT TIME ZONE 'Europe/Rome'
        AND COALESCE(f.submitted_at, f.created_at) < ${soglia}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM fir_xfir_rentri x
          WHERE x.tenant_id = f.tenant_id AND x.fir_id = f.id AND x.stato_formulario = ANY(${finali}::text[]))`
    return r?.n ?? 0
  }

  private async avvisiEsclusioni(
    tx: Tx,
    tenantId: string,
    admin: readonly string[],
    ora: Date,
    dataInizio: Date | null,
    stato: StatoEsclusioni | null,
    marcatori: OperazioneMarcatore[]
  ): Promise<number> {
    // Nessun giro di preparazione recente, o Redis giu: ne' avvisi ne' chiusure (il dato manca, non il problema).
    if (stato === null) return 0
    const { conteggi } = stato
    let avvisati = 0
    for (const motivo of MOTIVI_ESCLUSIONE) {
      let n = conteggi[motivo] ?? 0
      if (motivo === 'FIR_SENZA_XFIR' && n > 0)
        n =
          dataInizio === null
            ? 0
            : await this.firSenzaXfirOltreTolleranza(tx, tenantId, dataInizio, ora)
      const titolo = TITOLO_ESCLUSIONE[motivo]
      const viva = {
        tenantId,
        type: 'CONSERVAZIONE_VERSAMENTO_FALLITO' as const,
        relatedEntityType: 'ConservazioneEsclusione',
        title: titolo,
      }
      const avvisato = stato.avvisati.get(motivo) ?? null
      if (n === 0) {
        // Risolto: si chiude l'avviso vivo e si dimentica il marcatore.
        await tx.notification.deleteMany({ where: viva })
        if (avvisato !== null) marcatori.push({ motivo, conteggio: null })
        continue
      }
      if (avvisato !== null && n <= avvisato) {
        // Non e' peggiorato: nessun avviso. Se e' sceso, il testo vivo e il marcatore seguono il conteggio vero.
        if (n < avvisato) {
          await tx.notification.updateMany({
            where: viva,
            data: { message: messaggioEsclusione(motivo, n) },
          })
          marcatori.push({ motivo, conteggio: n })
        }
        continue
      }
      // Nuovo motivo o conteggio che sale: l'avviso nuovo SOSTITUISCE quello vivo (una sola notifica per ADMIN e motivo).
      await tx.notification.deleteMany({ where: viva })
      await this.notifica(tx, tenantId, admin, {
        type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
        title: titolo,
        message: messaggioEsclusione(motivo, n),
        severity: 'WARNING',
        relatedEntityId: null,
        relatedEntityType: 'ConservazioneEsclusione',
        actionUrl: URL_ESCLUSIONE[motivo],
      })
      marcatori.push({ motivo, conteggio: n })
      avvisati++
    }
    return avvisati
  }

  private async notifica(
    tx: Tx,
    tenantId: string,
    admin: readonly string[],
    n: {
      type: 'CONSERVAZIONE_VERSAMENTO_FALLITO' | 'CONSERVAZIONE_IN_SCADENZA'
      title: string
      message: string
      severity: 'WARNING' | 'ERROR'
      relatedEntityId: string | null
      relatedEntityType: string
      actionUrl: string
    }
  ): Promise<void> {
    await tx.notification.createMany({
      data: admin.map(userId => ({
        tenantId,
        userId,
        type: n.type,
        title: n.title,
        message: n.message,
        severity: n.severity,
        relatedEntityId: n.relatedEntityId,
        relatedEntityType: n.relatedEntityType,
        actionUrl: n.actionUrl,
        isRead: false,
      })),
    })
  }
}
