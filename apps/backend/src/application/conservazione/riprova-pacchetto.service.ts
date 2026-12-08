/**
 * «Riprova» e «Annulla» di un pacchetto di conservazione (C7, §4.4 e §4.7). Solo scritture dell'ADMIN.
 *
 * - Riprova: da `RIFIUTATO` o `ERRORE_VERSAMENTO` crea la versione successiva della STESSA chiave e dello STESSO
 *   ambiente. Non copia nulla dal pacchetto rifiutato: riapplica la selezione di C5 (`elenca`: data di inizio,
 *   periodo del registro, xFIR superato o non finale, esito PA, finestra ESTERNO, FIR cartacei) e ricostruisce
 *   documenti, metadati e indice con lo stesso costruttore della preparazione (`componiPacchetto`), con titolare,
 *   classe e responsabile di oggi. Se la sorgente non qualifica piu': 409 `NON_PIU_SELEZIONABILE`, nessuna versione.
 *   Prima ricontrolla le impronte dei byte del pacchetto rifiutato (`ricostruisciDocumenti`): una sorgente alterata
 *   o sparita da' 409 `SORGENTE_ALTERATA` e la chiave resta bloccata finche' un ADMIN non annulla il pacchetto con
 *   motivo `SORGENTE_ALTERATA` (B1 di C8: le sorgenti sono immutabili per trigger, quindi il caso indica una manomissione).
 *   Dopo un `RIFIUTATO` la preparazione (C5) non crea mai una versione nuova: nasce solo da qui.
 *   Una sola transazione: configurazione `FOR SHARE` (come C5: la PUT di C4 aspetta) e pacchetto `FOR UPDATE`,
 *   cosi' due «Riprova» insieme producono una sola versione nuova (la seconda trova il successore e risponde 409).
 * - Annulla: da `DA_VERSARE` a `ANNULLATO` con motivo `MANUALE` (D5); da `RIFIUTATO` o `ERRORE_VERSAMENTO` (B1 di C8)
 *   solo con motivo `SORGENTE_ALTERATA` e solo se il controllo delle impronte conferma la sorgente alterata: libera la
 *   chiave, la preparazione (C5) crea la versione successiva da dati correnti. Evento `ANNULLATO` con l'utente.
 *
 * Nei log nulla: la cronologia degli eventi e' la traccia di audit.
 */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { StatoPacchetto, TipoDocumentoConservazione } from '../../domain/conservazione/codici'
import { MetadatoMancanteError } from '../../domain/conservazione/metadati'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { impostaTimeoutLock } from '../listino/lock-listino'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import {
  NomeFileDuplicatoError,
  SORGENTI_CONSERVAZIONE,
  classiDocumentali,
  componiPacchetto,
  inserisciPacchetti,
  sorgentiPredefinite,
  type PacchettoDaInserire,
  type RigaConfigurazione,
  type SorgentiPerTipo,
} from './prepara-pacchetti.service'
import { giorno, type ContestoSorgente } from './sorgenti/sorgente'
import { SorgenteAlteraError, ricostruisciDocumenti } from './ricostruisci-documenti'

export interface PacchettoRiprovato {
  id: string
  tipo: TipoDocumentoConservazione
  chiaveNaturale: string
  versione: number
  stato: 'DA_VERSARE'
  sostituisceId: string
}

/** Motivi con cui un ADMIN annulla a mano: `MANUALE` da DA_VERSARE, `SORGENTE_ALTERATA` da ERRORE_VERSAMENTO (B1 di C8). */
export type MotivoAnnullamentoManuale = 'MANUALE' | 'SORGENTE_ALTERATA'
const MOTIVI_MANUALI: readonly MotivoAnnullamentoManuale[] = ['MANUALE', 'SORGENTE_ALTERATA']

export interface PacchettoAnnullato {
  id: string
  stato: 'ANNULLATO'
  motivoAnnullamento: MotivoAnnullamentoManuale
}

/** `elenca` scorre l'intera azienda: tetto della transazione come la preparazione (C5), il lock timeout resta di 10 s. */
const OPZIONI_TRANSAZIONE_RIPROVA = { timeout: 120_000, maxWait: 5_000 } as const

const STATI_RIPROVABILI: readonly StatoPacchetto[] = ['RIFIUTATO', 'ERRORE_VERSAMENTO']

interface RigaPacchetto {
  id: string
  tipo: string
  chiave_naturale: string
  versione: number
  stato: string
  ambiente: string
}

const nonTrovato = () =>
  new NotFoundException({ message: 'Pacchetto non trovato.', error: 'PACCHETTO_NON_TROVATO' })

const motivi = (esclusi: Record<string, number>): string => {
  const k = Object.keys(esclusi)
  return k.length > 0 ? ` (${k.join(', ')})` : ''
}

const conflitto = (error: string, message: string) => new ConflictException({ error, message })

@Injectable()
export class RiprovaPacchettoService {
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(SORGENTI_CONSERVAZIONE)
    private readonly sorgenti: SorgentiPerTipo = sorgentiPredefinite()
  ) {}

  async riprova(tenantId: string, utenteId: string, id: string): Promise<PacchettoRiprovato> {
    return await nelContestoTenant(tenantId, async () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          // Stesso ordine dei lock di C5: prima la configurazione (FOR SHARE), poi i pacchetti.
          const [config] = await tx.$queryRaw<RigaConfigurazione[]>`
            SELECT conservatore, ambiente, id_archivio, classi_documentali, tipi_attivi, responsabile_nome,
                   responsabile_ruolo, versamento_attivo, verificata_il, data_inizio
            FROM configurazioni_conservazione
            WHERE tenant_id = ${tenantId}::uuid
            FOR SHARE`
          const [vecchio] = await tx.$queryRaw<RigaPacchetto[]>`
            SELECT id::text AS id, tipo_documento::text AS tipo, chiave_naturale, versione, ambiente,
                   stato::text AS stato
            FROM pacchetti_conservazione
            WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
            FOR UPDATE`
          if (!vecchio) throw nonTrovato()
          if (!STATI_RIPROVABILI.includes(vecchio.stato as StatoPacchetto)) {
            throw conflitto(
              'NON_RIPROVABILE',
              'Si riprova solo un pacchetto rifiutato o in errore di versamento.'
            )
          }
          const [successore] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM pacchetti_conservazione
            WHERE tenant_id = ${tenantId}::uuid AND ambiente = ${vecchio.ambiente}
              AND chiave_naturale = ${vecchio.chiave_naturale} AND versione > ${vecchio.versione}
            LIMIT 1`
          if (successore) {
            throw conflitto(
              'NON_RIPROVABILE',
              'Esiste gia` una versione successiva di questo pacchetto.'
            )
          }
          if (!config) throw conflitto('CONFIGURAZIONE_ASSENTE', 'Conservazione non configurata.')
          // La versione successiva nasce nello stesso ambiente del predecessore (P1): il pacchetto di un
          // altro ambiente non si riprova qui.
          if (config.ambiente !== vecchio.ambiente) {
            throw conflitto(
              'AMBIENTE_CAMBIATO',
              'Il pacchetto appartiene a un altro ambiente rispetto a quello configurato.'
            )
          }
          const tipo = vecchio.tipo as TipoDocumentoConservazione
          if (!config.tipi_attivi.includes(tipo)) {
            throw conflitto('TIPO_NON_ATTIVO', 'Il tipo di documento non e` attivo.')
          }
          const classi = classiDocumentali(config.classi_documentali)
          if (!classi[tipo]) {
            throw conflitto('CLASSE_NON_CONFIGURATA', 'Manca la classe documentale del tipo.')
          }
          if (config.data_inizio === null) {
            throw conflitto('DATA_INIZIO_ASSENTE', 'Manca la data di inizio della conservazione.')
          }

          // I byte devono essere ancora quelli del pacchetto rifiutato (impronte ricontrollate).
          // Un pacchetto con una sorgente alterata o sparita non si riprova: vedi il report C7 (B1).
          try {
            await ricostruisciDocumenti(tx, tenantId, vecchio.id)
          } catch (errore) {
            if (errore instanceof SorgenteAlteraError) {
              throw conflitto(
                'SORGENTE_ALTERATA',
                'Una sorgente e` cambiata o sparita: il pacchetto non si puo` ricostruire.'
              )
            }
            throw errore
          }
          const azienda = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { partitaIva: true, codiceFiscale: true },
          })
          const titolare = azienda
            ? { partita_iva: azienda.partitaIva, codice_fiscale: azienda.codiceFiscale }
            : undefined
          if (!titolare) throw nonTrovato()

          // Stessa selezione e stesso costruttore della preparazione (C5): data di inizio, periodo del registro,
          // xFIR superato o non finale, esito PA, finestra ESTERNO, FIR cartacei. Se la sorgente non ne soddisfa
          // piu` le regole, nessuna versione.
          const sorgente = this.sorgenti[tipo]
          const ctx: ContestoSorgente = {
            tenantId,
            dataInizio: new Date(`${giorno(config.data_inizio)}T00:00:00.000Z`),
            titolare: { partitaIva: titolare.partita_iva, codiceFiscale: titolare.codice_fiscale },
          }
          const { candidati, esclusi } = await sorgente.elenca(tx, ctx)
          const rif = candidati.find(c => c.chiave === vecchio.chiave_naturale)
          if (!rif) {
            throw conflitto(
              'NON_PIU_SELEZIONABILE',
              `La sorgente non rispetta piu' le regole di selezione${motivi(esclusi)}.`
            )
          }
          const [costruito] = await sorgente.costruisci(tx, ctx, [rif])
          if (!costruito || costruito.tipo === 'SALTATO') {
            throw conflitto(
              'NON_PIU_SELEZIONABILE',
              `La sorgente non e' piu' versabile${costruito ? ` (${costruito.motivo})` : ''}.`
            )
          }
          const nuovoVersione = vecchio.versione + 1
          let nuovo: PacchettoDaInserire
          try {
            nuovo = componiPacchetto(
              tipo,
              costruito.pacchetto,
              { rif, versione: nuovoVersione, sostituisceId: vecchio.id },
              [],
              config,
              classi,
              titolare,
              this.orologio()
            )
          } catch (errore) {
            if (errore instanceof MetadatoMancanteError) {
              throw conflitto(
                'METADATO_MANCANTE',
                `Metadato obbligatorio mancante: ${errore.nome}.`
              )
            }
            if (errore instanceof NomeFileDuplicatoError) {
              throw conflitto('NOME_FILE_DUPLICATO', 'Due documenti con lo stesso nome file.')
            }
            throw errore
          }
          nuovo.eventoCodice = 'RIPROVA'
          nuovo.eventoMessaggio = `Nuova versione del pacchetto ${vecchio.id}`
          const inseriti = await inserisciPacchetti(tx, tenantId, config, [nuovo], utenteId)
          if (!inseriti.has(nuovo.id)) {
            throw conflitto(
              'OPERAZIONE_CONCORRENTE',
              'Un’altra operazione ha gia` preparato questo pacchetto: riprova tra poco.'
            )
          }
          // `clock_timestamp()`: i RIPROVATO vengono dopo il CREATO (che ha `now()` di inizio transazione),
          // quindi la cronologia ha un ordine fisso.
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id, creato_il)
            VALUES
              (${tenantId}::uuid, ${nuovo.id}::uuid, 'RIPROVATO', NULL,
               'DA_VERSARE'::stato_pacchetto_conservazione, 'RIPROVA',
               ${`Riprova del pacchetto ${vecchio.id} (versione ${vecchio.versione})`}, ${utenteId}::uuid,
               clock_timestamp()),
              (${tenantId}::uuid, ${vecchio.id}::uuid, 'RIPROVATO', ${vecchio.stato}::stato_pacchetto_conservazione,
               ${vecchio.stato}::stato_pacchetto_conservazione, 'RIPROVATO_COME',
               ${`Sostituito dal pacchetto ${nuovo.id}`}, ${utenteId}::uuid, clock_timestamp())`
          return {
            id: nuovo.id,
            tipo,
            chiaveNaturale: vecchio.chiave_naturale,
            versione: nuovoVersione,
            stato: 'DA_VERSARE' as const,
            sostituisceId: vecchio.id,
          }
        }, OPZIONI_TRANSAZIONE_RIPROVA)
        .catch(errore => this.traduci(errore))
    )
  }

  /**
   * Annulla a mano un pacchetto (D5 e B1 di C8).
   * - `DA_VERSARE` con motivo `MANUALE`;
   * - `RIFIUTATO` o `ERRORE_VERSAMENTO` (qualunque ultimo errore) con motivo `SORGENTE_ALTERATA`, ma solo se il
   *   controllo delle impronte conferma che una sorgente e' alterata o sparita (stesso controllo di «Riprova»): la
   *   chiave bloccata da una sorgente manomessa si scioglie cosi', con evento e utente a prova. Con la sorgente
   *   integra: 409 `SORGENTE_INTEGRA` (si usa «Riprova»).
   * Ogni altro stato: 409 `NON_ANNULLABILE`; stato giusto ma motivo sbagliato: 409 `MOTIVO_NON_AMMESSO`; motivo fuori
   * dai due: 400. La condizione sullo stato sta anche nell'UPDATE e la riga e' bloccata `FOR UPDATE`: contro una
   * prenotazione del job decide il DB.
   */
  async annulla(
    tenantId: string,
    utenteId: string,
    id: string,
    dati: { motivo: MotivoAnnullamentoManuale; nota?: string }
  ): Promise<PacchettoAnnullato> {
    if (!MOTIVI_MANUALI.includes(dati.motivo)) {
      throw new BadRequestException({
        error: 'MOTIVO_NON_AMMESSO',
        message: 'A mano si annulla solo con il motivo MANUALE o SORGENTE_ALTERATA.',
      })
    }
    const motivo = dati.motivo
    const nota = dati.nota?.trim()
    return await nelContestoTenant(tenantId, async () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          const [riga] = await tx.$queryRaw<{ stato: string; sostituito: boolean }[]>`
            SELECT stato::text AS stato,
                   EXISTS (SELECT 1 FROM pacchetti_conservazione s
                           WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id) AS sostituito
            FROM pacchetti_conservazione p
            WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${id}::uuid
            FOR UPDATE OF p`
          if (!riga) throw nonTrovato()
          const daSorgente = riga.stato === 'ERRORE_VERSAMENTO' || riga.stato === 'RIFIUTATO'
          // Un pacchetto gia' sostituito da una versione successiva e' chiuso: annullarlo non libera nulla.
          if ((riga.stato !== 'DA_VERSARE' && !daSorgente) || riga.sostituito) {
            throw conflitto(
              'NON_ANNULLABILE',
              'Si annulla solo un pacchetto ancora da versare, o rifiutato o in errore per una sorgente alterata.'
            )
          }
          const motivoAtteso: MotivoAnnullamentoManuale = daSorgente
            ? 'SORGENTE_ALTERATA'
            : 'MANUALE'
          if (motivo !== motivoAtteso) {
            throw conflitto(
              'MOTIVO_NON_AMMESSO',
              daSorgente
                ? 'Un pacchetto rifiutato o in errore si annulla con il motivo SORGENTE_ALTERATA.'
                : 'Un pacchetto da versare si annulla con il motivo MANUALE.'
            )
          }
          if (daSorgente) {
            // La prova: i byte delle sorgenti non coincidono piu' con le impronte del pacchetto (o sono spariti).
            let alterata = false
            try {
              await ricostruisciDocumenti(tx, tenantId, id)
            } catch (errore) {
              if (!(errore instanceof SorgenteAlteraError)) throw errore
              alterata = true
            }
            if (!alterata) {
              throw conflitto(
                'SORGENTE_INTEGRA',
                'Le sorgenti coincidono con il pacchetto: non c`e` nulla da sciogliere, si usa Riprova.'
              )
            }
          }
          const statoDa = riga.stato
          const annullati = await tx.$queryRaw<{ id: string }[]>`
            UPDATE pacchetti_conservazione
            SET stato = 'ANNULLATO', motivo_annullamento = ${motivo},
                versione_riga = versione_riga + 1, updated_at = now()
            WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND stato::text = ${statoDa}
            RETURNING id::text AS id`
          if (annullati.length === 0) {
            throw conflitto('NON_ANNULLABILE', 'Il pacchetto e` cambiato nel frattempo.')
          }
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id)
            VALUES (${tenantId}::uuid, ${id}::uuid, 'ANNULLATO', ${statoDa}::stato_pacchetto_conservazione,
                    'ANNULLATO'::stato_pacchetto_conservazione, ${motivo},
                    ${nota && nota !== '' ? nota : 'Annullato a mano'}, ${utenteId}::uuid)`
          return { id, stato: 'ANNULLATO' as const, motivoAnnullamento: motivo }
        }, OPZIONI_TRANSAZIONE_RIPROVA)
        .catch(errore => this.traduci(errore))
    )
  }

  private traduci(errore: unknown): never {
    if (errore instanceof Prisma.PrismaClientKnownRequestError) {
      const codiceDb = (errore.meta as { code?: unknown } | undefined)?.code
      // Unico violato (due versioni successive della stessa chiave) o lock timeout / deadlock / transazione scaduta.
      if (
        errore.code === 'P2002' ||
        codiceDb === '23505' ||
        errore.code === 'P2028' ||
        errore.code === 'P2034' ||
        codiceDb === '40P01' ||
        codiceDb === '55P03'
      ) {
        throw conflitto(
          'OPERAZIONE_CONCORRENTE',
          'Un’altra operazione sta usando questo pacchetto: riprova tra poco.'
        )
      }
    }
    throw errore
  }
}
