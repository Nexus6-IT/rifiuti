/**
 * «Riprova» e «Annulla» di un pacchetto di conservazione (C7, §4.4 e §4.7). Solo scritture dell'ADMIN.
 *
 * - Riprova: da `RIFIUTATO` o `ERRORE_VERSAMENTO` crea la versione successiva della STESSA chiave, ricostruita
 *   dalle sorgenti (`ricostruisciDocumenti` di C5: rilegge i byte e ne ricontrolla le impronte, non li copia)
 *   con indice e metadati rigenerati dal dominio C2 (nuova versione, identificativi, configurazione di oggi).
 *   Dopo un `RIFIUTATO` la preparazione (C5) non crea mai una versione nuova: nasce solo da qui.
 *   Una sola transazione: configurazione `FOR SHARE` (come C5: la PUT di C4 aspetta) e pacchetto `FOR UPDATE`,
 *   cosi' due «Riprova» insieme producono una sola versione nuova (la seconda trova il successore e risponde 409).
 * - Annulla: da `DA_VERSARE` a `ANNULLATO` con motivo `MANUALE` (D5) ed evento `ANNULLATO`.
 *
 * Nei log nulla: la cronologia degli eventi e' la traccia di audit.
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'crypto'
import type { StatoPacchetto, TipoDocumentoConservazione } from '../../domain/conservazione/codici'
import { generaIndice } from '../../domain/conservazione/indice-pacchetto'
import { costruisciMetadati } from '../../domain/conservazione/metadati'
import { terminiConservazioneAnni } from '../../domain/conservazione/scadenze'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { impostaTimeoutLock, OPZIONI_TRANSAZIONE_SCRITTURA } from '../listino/lock-listino'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import { SorgenteAlteraError, ricostruisciDocumenti } from './ricostruisci-documenti'

export interface PacchettoRiprovato {
  id: string
  tipo: TipoDocumentoConservazione
  chiaveNaturale: string
  versione: number
  stato: 'DA_VERSARE'
  sostituisceId: string
}

export interface PacchettoAnnullato {
  id: string
  stato: 'ANNULLATO'
  motivoAnnullamento: 'MANUALE'
}

const STATI_RIPROVABILI: readonly StatoPacchetto[] = ['RIFIUTATO', 'ERRORE_VERSAMENTO']

interface RigaPacchetto {
  id: string
  tipo: string
  chiave_naturale: string
  versione: number
  stato: string
  periodo_da: string
  periodo_a: string
  scadenza: string | null
}

const nonTrovato = () =>
  new NotFoundException({ message: 'Pacchetto non trovato.', error: 'PACCHETTO_NON_TROVATO' })

const conflitto = (error: string, message: string) => new ConflictException({ error, message })

@Injectable()
export class RiprovaPacchettoService {
  /** Sostituibile nei test. */
  orologio: () => Date = () => new Date()

  constructor(private readonly prisma: PrismaService) {}

  async riprova(tenantId: string, utenteId: string, id: string): Promise<PacchettoRiprovato> {
    return await nelContestoTenant(tenantId, async () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          // Stesso ordine dei lock di C5: prima la configurazione (FOR SHARE), poi i pacchetti.
          const [config] = await tx.$queryRaw<
            {
              conservatore: string
              ambiente: string
              id_archivio: string
              classi_documentali: unknown
              tipi_attivi: string[]
              responsabile_nome: string | null
              responsabile_ruolo: string | null
            }[]
          >`
            SELECT conservatore, ambiente, id_archivio, classi_documentali, tipi_attivi, responsabile_nome,
                   responsabile_ruolo
            FROM configurazioni_conservazione
            WHERE tenant_id = ${tenantId}::uuid
            FOR SHARE`
          const [vecchio] = await tx.$queryRaw<RigaPacchetto[]>`
            SELECT id::text AS id, tipo_documento::text AS tipo, chiave_naturale, versione, stato::text AS stato,
                   periodo_da::text AS periodo_da, periodo_a::text AS periodo_a,
                   scadenza_versamento::text AS scadenza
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
            WHERE tenant_id = ${tenantId}::uuid AND chiave_naturale = ${vecchio.chiave_naturale}
              AND versione > ${vecchio.versione}
            LIMIT 1`
          if (successore) {
            throw conflitto(
              'NON_RIPROVABILE',
              'Esiste gia` una versione successiva di questo pacchetto.'
            )
          }
          if (!config) throw conflitto('CONFIGURAZIONE_ASSENTE', 'Conservazione non configurata.')
          const tipo = vecchio.tipo as TipoDocumentoConservazione
          if (!config.tipi_attivi.includes(tipo)) {
            throw conflitto('TIPO_NON_ATTIVO', 'Il tipo di documento non e` attivo.')
          }
          const classi =
            config.classi_documentali !== null &&
            typeof config.classi_documentali === 'object' &&
            !Array.isArray(config.classi_documentali)
              ? (config.classi_documentali as Record<string, unknown>)
              : {}
          const classe = classi[tipo]
          if (typeof classe !== 'string' || classe.trim() === '') {
            throw conflitto('CLASSE_NON_CONFIGURATA', 'Manca la classe documentale del tipo.')
          }

          // Byte riletti dalle sorgenti, con le impronte ricontrollate contro quelle del pacchetto rifiutato.
          let contenuti: Awaited<ReturnType<typeof ricostruisciDocumenti>>
          try {
            contenuti = await ricostruisciDocumenti(tx, tenantId, vecchio.id)
          } catch (errore) {
            if (errore instanceof SorgenteAlteraError) {
              throw conflitto(
                'SORGENTE_ALTERATA',
                'Una sorgente e` cambiata o sparita: il pacchetto non si puo` ricostruire.'
              )
            }
            throw errore
          }
          const righeDocumenti = await tx.$queryRaw<
            { sorgente_tabella: string; sorgente_id: string; metadati: unknown }[]
          >`
            SELECT sorgente_tabella, sorgente_id::text AS sorgente_id, metadati
            FROM documenti_pacchetto_conservazione
            WHERE tenant_id = ${tenantId}::uuid AND pacchetto_id = ${vecchio.id}::uuid
            ORDER BY ordine`
          if (righeDocumenti.length !== contenuti.length) {
            throw new Error('Documenti del pacchetto incoerenti con la ricostruzione')
          }
          const [titolare] = await tx.$queryRaw<
            { partita_iva: string; codice_fiscale: string | null }[]
          >`SELECT partita_iva, codice_fiscale FROM tenants WHERE id = ${tenantId}::uuid`
          if (!titolare) throw nonTrovato()

          const nuovoId = randomUUID()
          const versione = vecchio.versione + 1
          const documenti = contenuti.map((d, i) => {
            const ordine = i + 1
            const metadati = costruisciMetadati(tipo, {
              ...d.metadati,
              identificativo: `${nuovoId}:${ordine}`,
              versione,
              tempo_conservazione_anni: terminiConservazioneAnni(tipo),
              classe_documentale: classe,
              responsabile_nome: config.responsabile_nome,
              responsabile_ruolo: config.responsabile_ruolo,
            })
            return {
              ordine,
              nome_file: d.nomeFile,
              tipo_mime: d.tipoMime,
              sha256: d.sha256,
              dimensione: d.contenuto.length,
              metadati,
              sorgente_tabella: righeDocumenti[i].sorgente_tabella,
              sorgente_id: righeDocumenti[i].sorgente_id,
            }
          })
          const indice = generaIndice({
            id: nuovoId,
            tipo,
            versione,
            chiaveNaturale: vecchio.chiave_naturale,
            titolare: {
              partitaIva: titolare.partita_iva,
              codiceFiscale: titolare.codice_fiscale ?? undefined,
            },
            periodo: {
              da: new Date(`${vecchio.periodo_da}T00:00:00.000Z`),
              a: new Date(`${vecchio.periodo_a}T00:00:00.000Z`),
            },
            creatoIl: this.orologio(),
            documenti: documenti.map(d => ({
              nomeFile: d.nome_file,
              tipoMime: d.tipo_mime,
              dimensione: d.dimensione,
              sha256: d.sha256,
              metadati: d.metadati,
            })),
          })

          await tx.$executeRaw`
            INSERT INTO pacchetti_conservazione
              (id, tenant_id, tipo_documento, chiave_naturale, versione, sostituisce_id, conservatore, ambiente,
               id_archivio, periodo_da, periodo_a, scadenza_versamento, indice, indice_sha256, numero_documenti,
               dimensione_byte, creato_da, updated_at)
            VALUES (${nuovoId}::uuid, ${tenantId}::uuid, ${tipo}::tipo_documento_conservazione,
                    ${vecchio.chiave_naturale}, ${versione}, ${vecchio.id}::uuid, ${config.conservatore},
                    ${config.ambiente}, ${config.id_archivio}, ${vecchio.periodo_da}::date,
                    ${vecchio.periodo_a}::date, ${vecchio.scadenza}::date,
                    decode(${indice.xml.toString('base64')}, 'base64'), ${indice.sha256}, ${documenti.length},
                    ${documenti.reduce((s, d) => s + d.dimensione, 0)}, ${utenteId}::uuid, now())`
          await tx.$executeRaw`
            INSERT INTO documenti_pacchetto_conservazione
              (tenant_id, pacchetto_id, ordine, nome_file, tipo_mime, sha256, dimensione, metadati,
               sorgente_tabella, sorgente_id)
            SELECT ${tenantId}::uuid, ${nuovoId}::uuid, x.ordine, x.nome_file, x.tipo_mime, x.sha256,
                   x.dimensione, x.metadati, x.sorgente_tabella, x.sorgente_id
            FROM jsonb_to_recordset(${JSON.stringify(documenti)}::jsonb) AS x(
              ordine int, nome_file text, tipo_mime text, sha256 text, dimensione bigint, metadati jsonb,
              sorgente_tabella text, sorgente_id uuid)`
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id)
            VALUES
              (${tenantId}::uuid, ${nuovoId}::uuid, 'CREATO', NULL, 'DA_VERSARE'::stato_pacchetto_conservazione,
               'RIPROVA', ${`Nuova versione del pacchetto ${vecchio.id}`}, ${utenteId}::uuid),
              (${tenantId}::uuid, ${nuovoId}::uuid, 'RIPROVATO', NULL,
               'DA_VERSARE'::stato_pacchetto_conservazione, 'RIPROVA',
               ${`Riprova del pacchetto ${vecchio.id} (versione ${vecchio.versione})`}, ${utenteId}::uuid),
              (${tenantId}::uuid, ${vecchio.id}::uuid, 'RIPROVATO', ${vecchio.stato}::stato_pacchetto_conservazione,
               ${vecchio.stato}::stato_pacchetto_conservazione, 'RIPROVATO_COME',
               ${`Sostituito dal pacchetto ${nuovoId}`}, ${utenteId}::uuid)`
          return {
            id: nuovoId,
            tipo,
            chiaveNaturale: vecchio.chiave_naturale,
            versione,
            stato: 'DA_VERSARE' as const,
            sostituisceId: vecchio.id,
          }
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
        .catch(errore => this.traduci(errore))
    )
  }

  /**
   * Annulla a mano (D5) un pacchetto `DA_VERSARE`: il motivo e' sempre `MANUALE`, gli altri sono automatici (PUT di C4).
   * Un pacchetto gia' prenotato, versato o chiuso non si annulla (409 `NON_ANNULLABILE`).
   */
  async annulla(
    tenantId: string,
    utenteId: string,
    id: string,
    dati: { motivo: 'MANUALE'; nota?: string }
  ): Promise<PacchettoAnnullato> {
    if ((dati.motivo as string) !== 'MANUALE') {
      throw new BadRequestException({
        error: 'MOTIVO_NON_AMMESSO',
        message: 'A mano si annulla solo con il motivo MANUALE.',
      })
    }
    const nota = dati.nota?.trim()
    return await nelContestoTenant(tenantId, async () =>
      this.prisma
        .$transaction(async tx => {
          await impostaTimeoutLock(tx)
          // La condizione sullo stato e' nell'UPDATE: contro una prenotazione concomitante del job decide il DB.
          const annullati = await tx.$queryRaw<{ id: string }[]>`
            UPDATE pacchetti_conservazione
            SET stato = 'ANNULLATO', motivo_annullamento = 'MANUALE',
                versione_riga = versione_riga + 1, updated_at = now()
            WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND stato = 'DA_VERSARE'
            RETURNING id::text AS id`
          if (annullati.length === 0) {
            const [esistente] = await tx.$queryRaw<{ id: string }[]>`
              SELECT id::text AS id FROM pacchetti_conservazione
              WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`
            if (!esistente) throw nonTrovato()
            throw conflitto('NON_ANNULLABILE', 'Si annulla solo un pacchetto ancora da versare.')
          }
          await tx.$executeRaw`
            INSERT INTO eventi_pacchetto_conservazione
              (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id)
            VALUES (${tenantId}::uuid, ${id}::uuid, 'ANNULLATO', 'DA_VERSARE'::stato_pacchetto_conservazione,
                    'ANNULLATO'::stato_pacchetto_conservazione, 'MANUALE',
                    ${nota && nota !== '' ? nota : 'Annullato a mano'}, ${utenteId}::uuid)`
          return { id, stato: 'ANNULLATO' as const, motivoAnnullamento: 'MANUALE' as const }
        }, OPZIONI_TRANSAZIONE_SCRITTURA)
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
