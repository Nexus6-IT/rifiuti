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
// Esclusioni della preparazione, dove vivono. Non esiste (e non si crea) una tabella che le persista: si RICALCOLANO
// dalle sorgenti con la stessa selezione di C5 (`Sorgente.elenca`/`costruisci` e `componiPacchetto`, esportati), in sola
// lettura e con lo stesso tetto per tipo del giro di preparazione. Una tabella andrebbe tenuta allineata alle sorgenti
// (un FIR che riceve il suo xFIR, un metadato corretto: l'esclusione sparisce da sola, in una tabella no) e sarebbe una
// seconda verita'. Deduplica: una notifica vale finche' non scade (30 giorni) e si ripete solo se il TESTO cambia, cioe'
// se cambia il conteggio; a conteggio invariato il giro dopo tace, dopo la scadenza ricorda.
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { TenantContext } from '../../core/context/tenant-context'
import {
  TIPI_DOCUMENTO_CONSERVAZIONE,
  type StatoPacchetto,
  type TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'
import { MetadatoMancanteError } from '../../domain/conservazione/metadati'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  LIMITE_PACCHETTI_PER_TIPO,
  NomeFileDuplicatoError,
  SORGENTI_CONSERVAZIONE,
  classiDocumentali,
  componiPacchetto,
  decidiVersione,
  sorgentiPredefinite,
  type PacchettoEsistente,
  type RigaConfigurazione,
  type SorgentiPerTipo,
} from './prepara-pacchetti.service'
import {
  giorno,
  type ContestoSorgente,
  type RiferimentoSorgente,
  type Tx,
} from './sorgenti/sorgente'

/** `INCERTO` da cosi' tanto: serve una persona. */
export const SOGLIA_INCERTO_MS = 3_600_000
/** `VERSATO` da cosi' tanto senza rapporto: serve una persona. */
export const SOGLIA_SENZA_RAPPORTO_MS = 48 * 3_600_000
/** Preavviso della scadenza del versamento del registro. */
export const PREAVVISO_SCADENZA_GIORNI = 30
const LIMITE_PER_GIRO = 100
const GIORNO_MS = 86_400_000
const URL_CONSERVAZIONE = '/conservazione'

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

type MotivoEsclusione = 'METADATO_MANCANTE' | 'FIR_SENZA_XFIR' | 'CLASSE_NON_CONFIGURATA'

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

interface Esclusione {
  motivo: MotivoEsclusione
  totale: number
  perTipo: Partial<Record<TipoDocumentoConservazione, number>>
}

const ETICHETTA_TIPO: Record<TipoDocumentoConservazione, string> = {
  REGISTRO: 'registro',
  FIR: 'FIR',
  FATTURA: 'fattura',
}

function codice(errore: string | null): string {
  return errore ? ` (codice ${errore})` : ''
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

const TITOLO_ESCLUSIONE: Record<MotivoEsclusione, string> = {
  METADATO_MANCANTE: 'Conservazione: documenti esclusi per metadati mancanti',
  FIR_SENZA_XFIR: 'Conservazione: formulari senza xFIR',
  CLASSE_NON_CONFIGURATA: 'Conservazione: classe documentale non configurata',
}

function elencoTipi(perTipo: Esclusione['perTipo'], conConteggio: boolean): string {
  return TIPI_DOCUMENTO_CONSERVAZIONE.filter(t => perTipo[t])
    .map(t => (conConteggio ? `${ETICHETTA_TIPO[t]} ${perTipo[t]}` : ETICHETTA_TIPO[t]))
    .join(', ')
}

function messaggioEsclusione(e: Esclusione): string {
  switch (e.motivo) {
    case 'METADATO_MANCANTE':
      return `${e.totale} documenti non sono stati preparati per la conservazione perché manca un metadato obbligatorio (${elencoTipi(e.perTipo, true)}). Finché il dato manca non saranno versati: controlla i dati dei documenti.`
    case 'FIR_SENZA_XFIR':
      return `${e.totale} formulari in stato finale non hanno ancora un xFIR dell'ente da conservare. Un formulario senza xFIR non entra in conservazione: verifica lo scarico dei formulari da RENTRI.`
    case 'CLASSE_NON_CONFIGURATA':
      return `Per ${e.totale} tipi di documento attivi non è configurata la classe documentale (${elencoTipi(e.perTipo, false)}): finché manca, nessun documento di quel tipo viene preparato.`
  }
}

/** `Date` (colonna `date`) -> `GG/MM/AAAA`. */
function formattaGiorno(d: Date): string {
  const [a, m, g] = giorno(new Date(d)).split('-')
  return `${g}/${m}/${a}`
}

@Injectable()
export class AvvisiConservazioneService {
  private readonly logger = new Logger(AvvisiConservazioneService.name)

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(SORGENTI_CONSERVAZIONE)
    private readonly sorgenti: SorgentiPerTipo = sorgentiPredefinite()
  ) {}

  async giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroAvvisi> {
    const nullo: EsitoGiroAvvisi = { avvisiPacchetto: 0, avvisiScadenza: 0, avvisiEsclusioni: 0 }
    return await TenantContext.run({ tenantId }, async () => {
      // Il ricalcolo delle esclusioni legge i byte delle sorgenti: sta in una transazione sua, di sola lettura e
      // SENZA il lock degli avvisi, cosi' due istanze non restano in coda su una lettura lunga.
      const esclusioni = await this.prisma.$transaction(
        tx => this.calcolaEsclusioni(tx, tenantId, ora),
        { timeout: 120_000, maxWait: 30_000 }
      )
      return await this.prisma.$transaction(
        async tx => {
          // Un solo giro alla volta per azienda (anche fra processi): la deduplica legge e poi scrive.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`conservazione_avvisi:${tenantId}`}, 0))`
          const [config] = await tx.$queryRaw<{ ambiente: string }[]>`
            SELECT ambiente FROM configurazioni_conservazione WHERE tenant_id = ${tenantId}::uuid`
          if (!config) return nullo
          const admin = await tx.user.findMany({
            where: { tenantId, role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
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
            avvisiEsclusioni: await this.avvisiEsclusioni(tx, tenantId, ids, ora, esclusioni),
          }
        },
        { timeout: 60_000, maxWait: 30_000 }
      )
    })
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
    const righe = await tx.$queryRaw<RigaPacchettoDaAvvisare[]>`
      SELECT x.id, x.tipo, x.versione, x.errore, x.motivo
      FROM (
        SELECT p.id::text AS id, p.tipo_documento::text AS tipo, p.versione, p.ultimo_errore_codice AS errore,
               p.updated_at, p.tenant_id,
               CASE
                 WHEN p.stato = 'ERRORE_VERSAMENTO' THEN 'ERRORE_VERSAMENTO'
                 WHEN p.stato = 'RIFIUTATO' THEN 'RIFIUTATO'
                 WHEN p.stato = 'INCERTO' AND p.updated_at < ${sogliaIncerto}::timestamptz THEN 'INCERTO'
                 WHEN p.stato = 'CONSERVATO' AND p.rapporto_corrisponde = false THEN 'RAPPORTO_NON_CORRISPONDENTE'
                 WHEN p.stato = 'VERSATO' AND p.updated_at < ${sogliaSenzaRapporto}::timestamptz THEN 'VERSATO_SENZA_RAPPORTO'
               END AS motivo
        FROM pacchetti_conservazione p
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
      ORDER BY x.updated_at, x.id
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
    const limite = giorno(new Date(ora.getTime() + PREAVVISO_SCADENZA_GIORNI * GIORNO_MS))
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
      })
    }
    return gruppi.length
  }

  // ---- 3. esclusioni della preparazione -----------------------------------------------------------------------

  /**
   * Ricalcola, in sola lettura, che cosa la preparazione lascerebbe fuori adesso. Stesse pre-condizioni della
   * preparazione (configurazione verificata, versamento attivo, data di inizio): se non scattano, niente esclusioni.
   */
  private async calcolaEsclusioni(tx: Tx, tenantId: string, ora: Date): Promise<Esclusione[]> {
    const [config] = await tx.$queryRaw<RigaConfigurazione[]>`
      SELECT conservatore, ambiente, id_archivio, classi_documentali, tipi_attivi, responsabile_nome,
             responsabile_ruolo, versamento_attivo, verificata_il, data_inizio
      FROM configurazioni_conservazione
      WHERE tenant_id = ${tenantId}::uuid`
    if (
      !config ||
      config.verificata_il === null ||
      !config.versamento_attivo ||
      config.data_inizio === null
    )
      return []
    const [titolare] = await tx.$queryRaw<{ partita_iva: string; codice_fiscale: string | null }[]>`
      SELECT partita_iva, codice_fiscale FROM tenants WHERE id = ${tenantId}::uuid`
    if (!titolare) return []
    const ctx: ContestoSorgente = {
      tenantId,
      dataInizio: new Date(`${giorno(config.data_inizio)}T00:00:00.000Z`),
      titolare: { partitaIva: titolare.partita_iva, codiceFiscale: titolare.codice_fiscale },
    }
    const classi = classiDocumentali(config.classi_documentali)
    const conteggi: Record<MotivoEsclusione, Esclusione['perTipo']> = {
      METADATO_MANCANTE: {},
      FIR_SENZA_XFIR: {},
      CLASSE_NON_CONFIGURATA: {},
    }
    for (const tipo of TIPI_DOCUMENTO_CONSERVAZIONE) {
      if (!config.tipi_attivi.includes(tipo)) continue
      if (!classi[tipo]) {
        conteggi.CLASSE_NON_CONFIGURATA[tipo] = 1
        continue
      }
      const sorgente = this.sorgenti[tipo]
      const { candidati, esclusi } = await sorgente.elenca(tx, ctx)
      const senzaXfir = esclusi['FIR_SENZA_XFIR']
      if (senzaXfir) conteggi.FIR_SENZA_XFIR[tipo] = senzaXfir
      if (candidati.length === 0) continue
      // Solo i candidati che la preparazione creerebbe (gli altri sono gia' preparati o da «Riprova»), con lo stesso
      // tetto per tipo: il resto si guarda quando il giro di preparazione li avra' smaltiti.
      const esistenti = await this.leggiEsistenti(
        tx,
        tenantId,
        config.ambiente,
        candidati.map(c => c.chiave)
      )
      const nuovi: { rif: RiferimentoSorgente; versione: number; sostituisceId: string | null }[] =
        []
      for (const rif of candidati) {
        const d = decidiVersione(esistenti.get(rif.chiave) ?? [])
        if (d.azione === 'CREA')
          nuovi.push({ rif, versione: d.versione, sostituisceId: d.sostituisceId })
      }
      const scelti = nuovi.slice(0, LIMITE_PACCHETTI_PER_TIPO)
      if (scelti.length === 0) continue
      const costruiti = await sorgente.costruisci(
        tx,
        ctx,
        scelti.map(s => s.rif)
      )
      const perChiave = new Map(scelti.map(s => [s.rif.chiave, s]))
      for (const c of costruiti) {
        if (c.tipo !== 'PRONTO') continue
        const scelta = perChiave.get(c.pacchetto.chiave)
        if (!scelta) continue
        try {
          componiPacchetto(tipo, c.pacchetto, scelta, [], config, classi, titolare, ora)
        } catch (errore) {
          if (errore instanceof MetadatoMancanteError)
            conteggi.METADATO_MANCANTE[tipo] = (conteggi.METADATO_MANCANTE[tipo] ?? 0) + 1
          else if (!(errore instanceof NomeFileDuplicatoError)) throw errore
        }
      }
    }
    return (Object.keys(conteggi) as MotivoEsclusione[]).flatMap(motivo => {
      const totale = Object.values(conteggi[motivo]).reduce((a, n) => a + (n ?? 0), 0)
      return totale > 0 ? [{ motivo, totale, perTipo: conteggi[motivo] }] : []
    })
  }

  private async leggiEsistenti(
    tx: Tx,
    tenantId: string,
    ambiente: string,
    chiavi: readonly string[]
  ): Promise<Map<string, PacchettoEsistente[]>> {
    const righe = await tx.$queryRaw<
      { id: string; chiave_naturale: string; versione: number; stato: StatoPacchetto }[]
    >`
      SELECT p.id::text AS id, p.chiave_naturale, p.versione, p.stato::text AS stato
      FROM pacchetti_conservazione p
      WHERE p.tenant_id = ${tenantId}::uuid AND p.ambiente = ${ambiente}
        AND p.chiave_naturale = ANY(${[...chiavi]}::text[])`
    const perChiave = new Map<string, PacchettoEsistente[]>()
    for (const r of righe) {
      const lista = perChiave.get(r.chiave_naturale) ?? []
      lista.push({ id: r.id, versione: r.versione, stato: r.stato })
      perChiave.set(r.chiave_naturale, lista)
    }
    return perChiave
  }

  private async avvisiEsclusioni(
    tx: Tx,
    tenantId: string,
    admin: readonly string[],
    ora: Date,
    esclusioni: readonly Esclusione[]
  ): Promise<number> {
    let avvisati = 0
    for (const e of esclusioni) {
      const titolo = TITOLO_ESCLUSIONE[e.motivo]
      const messaggio = messaggioEsclusione(e)
      // Stesso titolo e stesso testo (cioe' stesso conteggio) ancora in vita: il giro dopo tace.
      const [esiste] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
        WHERE tenant_id = ${tenantId}::uuid AND type = 'CONSERVAZIONE_VERSAMENTO_FALLITO'
          AND related_entity_type = 'ConservazioneEsclusione' AND title = ${titolo}
          AND message = ${messaggio} AND expires_at > ${ora}::timestamptz`
      if ((esiste?.n ?? 0) > 0) continue
      await this.notifica(tx, tenantId, admin, {
        type: 'CONSERVAZIONE_VERSAMENTO_FALLITO',
        title: titolo,
        message: messaggio,
        severity: 'WARNING',
        relatedEntityId: null,
        relatedEntityType: 'ConservazioneEsclusione',
      })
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
        actionUrl: URL_CONSERVAZIONE,
        isRead: false,
      })),
    })
  }
}
