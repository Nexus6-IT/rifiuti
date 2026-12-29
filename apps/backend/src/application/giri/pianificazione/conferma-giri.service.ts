/**
 * Conferma dei giri: l'unica scrittura della pianificazione, in una sola transazione (tutto o niente).
 *
 * Prima si bloccano i ritiri inviati (`FOR UPDATE`, in ordine di id: due conferme insieme non si bloccano
 * a vicenda) e si controlla che siano come li ha visti chi conferma, poi si ricaricano i dati e si
 * validano i giri. Il lock va in conflitto con il `FOR SHARE` del trigger `firs_ritiro_controlli`, quindi
 * il FIR attivo si cerca solo DOPO averlo preso. Mezzi, autisti e ritiri del client sono solo id: valgono
 * se ricompaiono nei dati dell'azienda appena ricaricati.
 */
import { Inject, Injectable, Optional } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import {
  distanzeInLineaDAria,
  ordiniSalvati,
  verificaAssegnazione,
  type ErroreAssegnazione,
} from '../../../domain/giri'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { RitiroConFirError, RitiroModificatoError } from '../../ritiri/errori-ritiri'
import { dataNellaFinestraGiro } from '../../ritiri/giro-vicino'
import { NOTIFICA_GIRO, type NotificaGiroPorta } from '../../ritiri/notifica-giro.porta'
import { CaricaInputRepository, type DatiPianificazione } from './carica-input.repository'
import { messaggioErrore, PianificazioneNonValidaError } from './errori-pianificazione'
import {
  VERSIONE_CON_FIR,
  type RichiestaConferma,
  type RitiroVersionato,
} from './pianificazione.tipi'

type Tx = Prisma.TransactionClient

interface RitiroBloccato {
  id: string
  stato: string
  data: string
  versione: number
  automezzoId: string | null
  autistaId: string | null
  ordineGiro: number | null
}

interface TappaDaScrivere {
  ritiroId: string
  automezzoId: string
  autistaId: string | null
  ordine: number
}

/** Tutto ciò che la conferma scrive, già deciso. */
interface Scritture {
  /** Ritiri liberi, o MANUALE sbloccati: mezzo, autista e ordine del giro. */
  assegnati: TappaDaScrivere[]
  /** MANUALE non sbloccati a cui mancano ordine o autista: prendono solo quelli. */
  completati: TappaDaScrivere[]
  azzerati: string[]
}

const TRANSAZIONE = { timeout: 30_000, maxWait: 5_000 }

@Injectable()
export class ConfermaGiriService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: CaricaInputRepository,
    @Optional() @Inject(NOTIFICA_GIRO) private readonly notificaGiro?: NotificaGiroPorta
  ) {}

  async conferma(tenantId: string, richiesta: RichiestaConferma): Promise<{ aggiornati: number }> {
    return nelContestoTenant(tenantId, async () => {
      const { aggiornati, autisti } = await this.prisma.$transaction(
        tx => this.scrivi(tx, tenantId, richiesta),
        TRANSAZIONE
      )
      this.avvisa(tenantId, richiesta.data, autisti)
      return { aggiornati }
    })
  }

  private async scrivi(
    tx: Tx,
    tenantId: string,
    richiesta: RichiestaConferma
  ): Promise<{ aggiornati: number; autisti: string[] }> {
    const inviati = [...richiesta.giri.flatMap(g => g.tappe), ...richiesta.nonAssegnati]
    const prima = await this.blocca(
      tx,
      tenantId,
      inviati.map(r => r.ritiroId)
    )
    await this.verificaNonCambiati(tx, tenantId, richiesta.data, inviati, prima)

    const dati = await this.repo.carica(tx, tenantId, richiesta)
    verificaAncoraAttuali(inviati, dati)
    this.verificaGiri(richiesta, dati)

    const scritture = daScrivere(richiesta, dati)
    const aggiornati =
      (await this.assegna(tx, tenantId, scritture.assegnati)) +
      (await this.completa(tx, tenantId, scritture.completati)) +
      (await this.azzera(tx, tenantId, scritture.azzerati))
    return { aggiornati, autisti: autistiDaAvvisare(prima, scritture) }
  }

  private async blocca(
    tx: Tx,
    tenantId: string,
    ids: string[]
  ): Promise<Map<string, RitiroBloccato>> {
    const righe = await tx.$queryRaw<RitiroBloccato[]>`
      SELECT id::text AS id, stato::text AS stato, to_char(data_prevista, 'YYYY-MM-DD') AS data, versione,
             automezzo_id::text AS "automezzoId", autista_id::text AS "autistaId",
             ordine_giro::int AS "ordineGiro"
      FROM ritiri
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${ids}::uuid[])
      ORDER BY id
      FOR UPDATE`
    return new Map(righe.map(r => [r.id, r]))
  }

  /** Un ritiro assente (inesistente o di un'altra azienda) lo segnala `verificaGiri`. */
  private async verificaNonCambiati(
    tx: Tx,
    tenantId: string,
    data: string,
    inviati: readonly RitiroVersionato[],
    attuali: ReadonlyMap<string, RitiroBloccato>
  ): Promise<void> {
    const righe = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT ritiro_id::text AS id
      FROM firs
      WHERE tenant_id = ${tenantId}::uuid AND ritiro_id = ANY(${[...attuali.keys()]}::uuid[])
        AND status::text <> 'CANCELLED'`
    const conFir = new Set(righe.map(r => r.id))
    for (const { ritiroId, versione } of inviati) {
      const attuale = attuali.get(ritiroId)
      if (!attuale) continue
      if (conFir.has(ritiroId) && versione !== VERSIONE_CON_FIR) throw new RitiroConFirError()
      const versioneAttuale = conFir.has(ritiroId) ? VERSIONE_CON_FIR : attuale.versione
      if (
        versione !== versioneAttuale ||
        attuale.stato !== 'PROGRAMMATO' ||
        attuale.data !== data
      ) {
        throw new RitiroModificatoError()
      }
    }
  }

  private verificaGiri(richiesta: RichiestaConferma, dati: DatiPianificazione): void {
    const { errori } = verificaAssegnazione(
      dati.input,
      {
        giri: richiesta.giri.map(g => ({
          automezzoId: g.automezzoId,
          autistaId: g.autistaId,
          ritiroIds: g.tappe.map(t => t.ritiroId),
        })),
      },
      distanzeInLineaDAria
    )
    const nelGiro = new Set(richiesta.giri.flatMap(g => g.tappe.map(t => t.ritiroId)))
    const tutti: ErroreAssegnazione[] = [...errori]
    const visti = new Set(nelGiro)
    for (const { ritiroId } of richiesta.nonAssegnati) {
      if (!dati.ritiri.has(ritiroId)) tutti.push({ codice: 'RITIRO_SCONOSCIUTO', ritiroId })
      if (visti.has(ritiroId)) tutti.push({ codice: 'RITIRO_DUPLICATO', ritiroId })
      visti.add(ritiroId)
    }
    const messaggi = tutti.map(e => messaggioErrore(e, dati))
    // Il dominio li rimette fra i non assegnati senza un errore: qui sarebbero scritti lo stesso.
    for (const r of dati.input.ritiri) {
      if (nelGiro.has(r.id) && r.punto === null && r.blocco === null) {
        messaggi.push(
          `Il ritiro da ${dati.ritiri.get(r.id)?.produttore} non ha le coordinate: non può stare in un giro.`
        )
      }
    }
    if (messaggi.length > 0) throw new PianificazioneNonValidaError([...new Set(messaggi)])
  }

  private async assegna(
    tx: Tx,
    tenantId: string,
    tappe: readonly TappaDaScrivere[]
  ): Promise<number> {
    if (tappe.length === 0) return 0
    return tx.$executeRaw`
      UPDATE ritiri r
      SET automezzo_id = v.automezzo_id, autista_id = v.autista_id, ordine_giro = v.ordine::smallint,
          pianificazione_origine = 'PROPOSTA', versione = r.versione + 1, updated_at = now()
      FROM unnest(${tappe.map(t => t.ritiroId)}::uuid[], ${tappe.map(t => t.automezzoId)}::uuid[],
                  ${tappe.map(t => t.autistaId)}::uuid[], ${tappe.map(t => t.ordine)}::int[])
        AS v(id, automezzo_id, autista_id, ordine)
      WHERE r.id = v.id AND r.tenant_id = ${tenantId}::uuid`
  }

  /** Riempie solo ciò che manca: i valori scelti a mano e l'origine restano. */
  private async completa(
    tx: Tx,
    tenantId: string,
    tappe: readonly TappaDaScrivere[]
  ): Promise<number> {
    if (tappe.length === 0) return 0
    // Prisma non accetta null negli array dei parametri: '' vale «nessun autista».
    return tx.$executeRaw`
      UPDATE ritiri r
      SET autista_id = COALESCE(r.autista_id, NULLIF(v.autista_id, '')::uuid),
          ordine_giro = COALESCE(r.ordine_giro, v.ordine::smallint),
          versione = r.versione + 1, updated_at = now()
      FROM unnest(${tappe.map(t => t.ritiroId)}::uuid[], ${tappe.map(t => t.autistaId ?? '')}::text[],
                  ${tappe.map(t => t.ordine)}::int[]) AS v(id, autista_id, ordine)
      WHERE r.id = v.id AND r.tenant_id = ${tenantId}::uuid`
  }

  private async azzera(tx: Tx, tenantId: string, ids: string[]): Promise<number> {
    const { count } = await tx.ritiro.updateMany({
      where: { tenantId, id: { in: ids } },
      data: {
        automezzoId: null,
        autistaId: null,
        ordineGiro: null,
        pianificazioneOrigine: null,
        versione: { increment: 1 },
      },
    })
    return count
  }

  /** Come `RitiriService.avvisaGiro`: dopo il commit, non si attende e non fa mai fallire la conferma. */
  private avvisa(tenantId: string, data: string, autisti: string[]): void {
    if (!this.notificaGiro || autisti.length === 0 || !dataNellaFinestraGiro(data)) return
    void Promise.resolve()
      .then(() => this.notificaGiro?.notificaGiroModificato(tenantId, autisti))
      .catch(() => undefined)
  }
}

/**
 * Confronta i ritiri inviati con quelli appena ricaricati. Il lock ferma le modifiche al ritiro ma non
 * l'annullamento del suo FIR: un ritiro inviato come fermo (versione 0) che non lo è più verrebbe scritto
 * senza che chi conferma lo sappia. Lo stesso per un ritiro fermo spostato su un altro mezzo e per i
 * ritiri nuovi, che non erano nell'anteprima.
 */
function verificaAncoraAttuali(
  inviati: readonly RitiroVersionato[],
  { ritiri }: DatiPianificazione
): void {
  for (const { ritiroId, versione } of inviati) {
    const attuale = ritiri.get(ritiroId)
    if (attuale && attuale.versione !== versione) throw new RitiroModificatoError()
  }
  const noti = new Set(inviati.map(r => r.ritiroId))
  if ([...ritiri.keys()].some(id => !noti.has(id))) {
    throw new RitiroModificatoError(
      'Nel frattempo ci sono ritiri nuovi in questa data: ricalcola i giri e riprova.'
    )
  }
}

function daScrivere(richiesta: RichiestaConferma, { input }: DatiPianificazione): Scritture {
  const ritiri = new Map(input.ritiri.map(r => [r.id, r]))
  const assegnati: TappaDaScrivere[] = []
  const completati: TappaDaScrivere[] = []
  for (const { automezzoId, autistaId, tappe } of richiesta.giri) {
    const delGiro = tappe.flatMap(t => ritiri.get(t.ritiroId) ?? [])
    const { ordini } = ordiniSalvati(delGiro)
    delGiro.forEach(({ id: ritiroId, blocco }, i) => {
      // Il ritiro fermo sta sul suo mezzo: un giro diverso non è quello salvato.
      if (blocco && blocco.automezzoId !== automezzoId) throw new RitiroModificatoError()
      const ordine = ordini[i]
      if (ordine === null || blocco?.motivo === 'FIR') return
      if (!blocco) {
        // Senza autista un giro ha solo tappe ferme: altrimenti `verificaGiri` lo ha già rifiutato.
        assegnati.push({ ritiroId, automezzoId, autistaId, ordine })
      } else if (blocco.ordineGiro === null || (blocco.autistaId === null && autistaId !== null)) {
        const suo = blocco.autistaId ?? autistaId
        completati.push({ ritiroId, automezzoId, autistaId: suo, ordine })
      }
    })
  }
  const azzerati = richiesta.nonAssegnati
    .map(r => r.ritiroId)
    .filter(id => ritiri.get(id)?.blocco === null)
  return { assegnati, completati, azzerati }
}

/** Autisti di prima e di dopo dei ritiri che cambiano davvero mezzo, autista o posizione. */
function autistiDaAvvisare(
  prima: ReadonlyMap<string, RitiroBloccato>,
  { assegnati, completati, azzerati }: Scritture
): string[] {
  const dopo = [
    ...assegnati,
    ...completati,
    ...azzerati.map(ritiroId => ({ ritiroId, automezzoId: null, autistaId: null, ordine: null })),
  ]
  const autisti = dopo.flatMap(d => {
    const p = prima.get(d.ritiroId)
    const cambiato =
      p?.automezzoId !== d.automezzoId || p?.autistaId !== d.autistaId || p?.ordineGiro !== d.ordine
    return cambiato ? [p?.autistaId, d.autistaId] : []
  })
  return [...new Set(autisti.filter((id): id is string => typeof id === 'string'))]
}
