/**
 * «Riscarica xFIR da RENTRI» (G2 della pila 7), solo ADMIN. Chiude il vicolo cieco di un pacchetto FIR con la sorgente
 * alterata: l'xFIR archiviato non coincide piu' con la sua impronta, il pacchetto e' ANNULLATO (o in errore) per
 * `SORGENTE_ALTERATA` e la preparazione salta il FIR (`SHA_NON_CORRISPONDE`) per sempre. Le sorgenti sono immutabili:
 * la riga alterata non si corregge, si scarica di nuovo l'xFIR dall'ente e si archivia una riga NUOVA
 * (`riscarico` + 1). La preparazione successiva rifa il pacchetto con la chiave del nuovo xFIR.
 *
 * Ammesso solo su un pacchetto FIR:
 * - `ANNULLATO` con motivo `SORGENTE_ALTERATA`, oppure
 * - `ERRORE_VERSAMENTO` con ultimo errore `SORGENTE_ALTERATA`,
 * e solo se le impronte, ricontrollate qui, confermano ancora la sorgente alterata o sparita (altrimenti
 * 409 `SORGENTE_INTEGRA`: non c'e' nulla da riscaricare). Richiede anche il modulo `rentri`. Se l'xFIR archiviato con
 * quell'hash e' integro, l'archivio risponde `XFIR_INTEGRO` e non crea nulla.
 *
 * La chiamata all'ente sta FUORI da ogni transazione. Nei messaggi e nei log nessun identificativo.
 */
import {
  BadGatewayException,
  HttpException,
  Logger,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { impostaTimeoutLock } from '../listino/lock-listino'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import { ScaricaXfirUseCase } from '../rentri/scarica-xfir.use-case'
import { SorgenteAlteraError, ricostruisciDocumenti } from './ricostruisci-documenti'

export interface EsitoRiscaricoXfir {
  /** La riga nuova dell'archivio xFIR (il candidato della prossima preparazione). */
  xfirId: string
  /** 0 se l'hash dell'ente non era mai stato archiviato (riga riscritta o sparita), n >= 1 per un riscarico. */
  riscarico: number
}

/** Regole del download dell'xFIR che per l'utente sono un conflitto (stesso insieme del controller RENTRI). */
const RULE_CONFLITTO = new Set([
  'FIR_NON_LEGATO_RENTRI',
  'XFIR_INTEGRO',
  'XFIR_NON_DISPONIBILE',
  'XFIR_NON_TROVATO',
  'XFIR_NON_CONSENTITO',
  'XFIR_NON_VALIDO',
  'XFIR_TROPPO_GRANDE',
])

const OPZIONI_LETTURA = { timeout: 30_000, maxWait: 5_000 } as const

const conflitto = (error: string, message: string) => new ConflictException({ error, message })

interface RigaPacchetto {
  tipo: string
  stato: string
  motivo_annullamento: string | null
  ultimo_errore_codice: string | null
}

@Injectable()
export class RiscaricaXfirService {
  private readonly logger = new Logger('RiscaricaXfirService')

  constructor(
    private readonly prisma: PrismaService,
    private readonly moduli: ModuliAttiviService,
    private readonly scarica: ScaricaXfirUseCase
  ) {}

  async riscarica(tenantId: string, utenteId: string, id: string): Promise<EsitoRiscaricoXfir> {
    const { firId, stato } = await this.verifica(tenantId, id)
    if (!(await this.moduli.tenantConModulo([tenantId], 'rentri')).has(tenantId)) {
      throw new ForbiddenException({
        error: 'MODULO_NON_ATTIVO',
        message: 'Il modulo RENTRI non è attivo per questa azienda.',
      })
    }
    let esito: Awaited<ReturnType<ScaricaXfirUseCase['execute']>>
    try {
      esito = await nelContestoTenant(tenantId, () =>
        this.scarica.execute({
          firId,
          tenantId,
          origine: 'MANUALE',
          riscaricoDopoAlterazione: true,
        })
      )
    } catch (errore) {
      // Il download e' avvenuto ma l'archivio era integro: nulla di nuovo, ma resta la traccia della richiesta.
      if (errore instanceof DomainException && errore.metadata?.rule === 'XFIR_INTEGRO') {
        try {
          await this.registraEvento(tenantId, utenteId, id, stato, 'XFIR_INTEGRO', {
            messaggio:
              'xFIR riscaricato dall’ente: l’archivio era già integro, nessuna nuova copia',
          })
        } catch {
          // La traccia e' accessoria: all'utente resta l'errore vero (409 XFIR_INTEGRO), non un 500.
          this.logger.warn('Evento del riscarico non scritto (archivio gia integro)')
        }
      }
      throw this.traduci(errore)
    }
    // `xfir` e' sempre valorizzato senza filtro per destinatario.
    const riscarico = esito.xfir?.riscarico ?? 0
    // Dopo un riscarico riuscito da ERRORE_VERSAMENTO l'ADMIN che ha agito chiude anche il vecchio pacchetto
    // (ANNULLATO, SORGENTE_ALTERATA), con evento e utente: la riconciliazione non lo fa da sola per una manomissione.
    await this.registraEvento(tenantId, utenteId, id, stato, 'XFIR_RISCARICATO', {
      messaggio: `xFIR riscaricato dall’ente: nuova copia archiviata (riscarico ${riscarico})`,
      annullaSeInErrore: true,
    })
    return { xfirId: esito.xfir?.id as string, riscarico }
  }

  /** Evento di audit sul pacchetto (solo inserimento): nessun cambio di stato, utente a prova, nessun identificativo. */
  private async registraEvento(
    tenantId: string,
    utenteId: string,
    pacchettoId: string,
    stato: string,
    codice: 'XFIR_RISCARICATO' | 'XFIR_INTEGRO',
    { messaggio, annullaSeInErrore = false }: { messaggio: string; annullaSeInErrore?: boolean }
  ): Promise<void> {
    await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        await tx.$executeRaw`
        INSERT INTO eventi_pacchetto_conservazione
          (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id, creato_il)
        VALUES
          (${tenantId}::uuid, ${pacchettoId}::uuid, 'XFIR_RISCARICATO',
           ${stato}::stato_pacchetto_conservazione, ${stato}::stato_pacchetto_conservazione,
           ${codice}, ${messaggio}, ${utenteId}::uuid, clock_timestamp())`
        if (!annullaSeInErrore || stato !== 'ERRORE_VERSAMENTO') return
        // Idempotente: la condizione sullo stato sta nell'UPDATE; se il pacchetto e' gia' cambiato non si fa nulla.
        const annullati = await tx.$queryRaw<{ id: string }[]>`
          UPDATE pacchetti_conservazione
          SET stato = 'ANNULLATO', motivo_annullamento = 'SORGENTE_ALTERATA',
              versione_riga = versione_riga + 1, updated_at = now()
          WHERE tenant_id = ${tenantId}::uuid AND id = ${pacchettoId}::uuid
            AND stato = 'ERRORE_VERSAMENTO'::stato_pacchetto_conservazione
          RETURNING id::text AS id`
        if (annullati.length === 0) return
        await tx.$executeRaw`
          INSERT INTO eventi_pacchetto_conservazione
            (tenant_id, pacchetto_id, tipo, stato_da, stato_a, codice, messaggio, utente_id)
          VALUES (${tenantId}::uuid, ${pacchettoId}::uuid, 'ANNULLATO',
                  'ERRORE_VERSAMENTO'::stato_pacchetto_conservazione,
                  'ANNULLATO'::stato_pacchetto_conservazione, 'SORGENTE_ALTERATA',
                  'Chiuso con il riscarico dell’xFIR', ${utenteId}::uuid)`
      })
    )
  }

  /** Controlla il pacchetto e le impronte; restituisce il FIR a cui appartiene l'xFIR. Transazione breve, solo letture. */
  private async verifica(tenantId: string, id: string): Promise<{ firId: string; stato: string }> {
    return await nelContestoTenant(tenantId, async () =>
      this.prisma.$transaction(async tx => {
        await impostaTimeoutLock(tx)
        const [p] = await tx.$queryRaw<RigaPacchetto[]>`
          SELECT tipo_documento::text AS tipo, stato::text AS stato, motivo_annullamento, ultimo_errore_codice
          FROM pacchetti_conservazione
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`
        if (!p) {
          throw new NotFoundException({
            message: 'Pacchetto non trovato.',
            error: 'PACCHETTO_NON_TROVATO',
          })
        }
        const ammesso =
          p.tipo === 'FIR' &&
          ((p.stato === 'ANNULLATO' && p.motivo_annullamento === 'SORGENTE_ALTERATA') ||
            (p.stato === 'ERRORE_VERSAMENTO' && p.ultimo_errore_codice === 'SORGENTE_ALTERATA'))
        if (!ammesso) {
          throw conflitto(
            'NON_RISCARICABILE',
            "Si riscarica l'xFIR solo per un pacchetto FIR annullato o in errore per una sorgente alterata."
          )
        }
        // La prova: i byte dell'xFIR non coincidono piu' con l'impronta del pacchetto (o la riga e' sparita).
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
            "L'xFIR archiviato coincide con il pacchetto: non c'è nulla da riscaricare."
          )
        }
        const [doc] = await tx.$queryRaw<{ fir_id: string | null }[]>`
          SELECT (regexp_match(pc.chiave_naturale, '^FIR:formulario:([0-9a-f-]{36}):'))[1] AS fir_id
          FROM pacchetti_conservazione pc
          WHERE pc.tenant_id = ${tenantId}::uuid AND pc.id = ${id}::uuid`
        if (!doc?.fir_id) {
          throw conflitto('NON_RISCARICABILE', 'Il pacchetto non è legato a un formulario.')
        }
        return { firId: doc.fir_id, stato: p.stato }
      }, OPZIONI_LETTURA)
    )
  }

  private traduci(errore: unknown): unknown {
    if (errore instanceof DomainException) {
      const rule = errore.metadata?.rule as string | undefined
      const dettaglio = errore.metadata?.details as string | undefined
      if (errore.code === 'NOT_FOUND') {
        return new NotFoundException({
          error: 'FIR_NON_TROVATO',
          message: 'Formulario non trovato.',
        })
      }
      if (errore.code === 'BUSINESS_RULE_VIOLATION' && rule && RULE_CONFLITTO.has(rule)) {
        return conflitto(rule, dettaglio ?? 'Riscarico non possibile.')
      }
      return errore
    }
    // Gia' una risposta HTTP significativa (es. credenziali mancanti segnalate come richiesta errata): resta com'e'.
    if (errore instanceof HttpException) return errore
    // Il resto, con o senza `status` (credenziali RENTRI mancanti o non valide, polling non concluso, rete assente,
    // 5xx a tentativi esauriti), viene dall'ente o dal suo collegamento: per l'utente e' «ente non disponibile».
    // Nel log solo il tipo dell'errore, mai il messaggio (potrebbe contenere identificativi).
    this.logger.warn(
      `Download dell'xFIR non riuscito (${errore instanceof Error ? errore.name : 'errore sconosciuto'})`
    )
    return new BadGatewayException({
      error: 'ENTE_NON_DISPONIBILE',
      message:
        "Impossibile contattare l'ente (RENTRI): controlla le credenziali RENTRI dell'azienda o riprova più tardi.",
    })
  }
}
