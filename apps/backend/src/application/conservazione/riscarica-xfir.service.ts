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
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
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
  constructor(
    private readonly prisma: PrismaService,
    private readonly moduli: ModuliAttiviService,
    // Il caso d'uso vive in RentriSyncModule, che non lo esporta: lo si risolve all'uso, a livello di applicazione.
    private readonly moduleRef: ModuleRef
  ) {}

  async riscarica(tenantId: string, _utenteId: string, id: string): Promise<EsitoRiscaricoXfir> {
    const firId = await this.verifica(tenantId, id)
    if (!(await this.moduli.tenantConModulo([tenantId], 'rentri')).has(tenantId)) {
      throw new ForbiddenException({
        error: 'MODULO_NON_ATTIVO',
        message: 'Il modulo RENTRI non è attivo per questa azienda.',
      })
    }
    const scarica = this.moduleRef.get(ScaricaXfirUseCase, { strict: false })
    try {
      const esito = await nelContestoTenant(tenantId, () =>
        scarica.execute({ firId, tenantId, origine: 'MANUALE', riscaricoDopoAlterazione: true })
      )
      // `xfir` e' sempre valorizzato senza filtro per destinatario.
      return { xfirId: esito.xfir?.id as string, riscarico: esito.xfir?.riscarico ?? 0 }
    } catch (errore) {
      throw this.traduci(errore)
    }
  }

  /** Controlla il pacchetto e le impronte; restituisce il FIR a cui appartiene l'xFIR. Transazione breve, solo letture. */
  private async verifica(tenantId: string, id: string): Promise<string> {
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
        return doc.fir_id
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
    // Errori dell'ente (HTTP 5xx o tentativi di resilienza esauriti, rete assente): non e' colpa dell'utente.
    const status = (errore as { status?: unknown } | null)?.status
    const codiceRete = (errore as { code?: unknown } | null)?.code
    if (
      (typeof status === 'number' && status >= 400) ||
      (typeof codiceRete === 'string' && /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/.test(codiceRete))
    ) {
      return new BadGatewayException({
        error: 'ENTE_NON_DISPONIBILE',
        message: "L'ente (RENTRI) non risponde o ha rifiutato la richiesta: riprova più tardi.",
      })
    }
    return errore
  }
}
