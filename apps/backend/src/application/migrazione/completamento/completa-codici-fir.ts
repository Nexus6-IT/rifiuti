/**
 * Completamento del codice R/D dei FIR importati PRIMA che l'import lo conservasse (`85143bef`).
 * La fonte e' il pacchetto di import (rigenerato con `migrazione:prepara` di oggi dallo stesso
 * staging): un record per chiave legacy. Il codice non si deduce mai da altro.
 *
 * Si riempie SOLO un codice vuoto di un FIR importato di questa azienda. Non si toccano (esito nel
 * rapporto) i FIR annullati, quelli con firme (il loro `documentHash` descrive il documento com'era),
 * quelli con un legame RENTRI e quelli che non coincidono col record (numero o recupero/smaltimento).
 * Lo stato (anche `COMPLETED`) non e' un impedimento: sono i FIR chiusi a cui manca la classificazione.
 *
 * Di default non scrive. In applica ogni FIR e' una transazione: lock sulla riga, controlli ripetuti,
 * `versione + 1`, audit. Idempotente. Solo col ruolo applicativo, dentro l'azienda (RLS).
 */
import { TenantContext } from '../../../core/context/tenant-context'
import { firAnnullato } from '../../../domain/fir/stati-fir'
import type { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import type { PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import { RecordFir, validaRecordFir } from '../pacchetto/record-fir'
import type { Tx } from '../caricamento/tipi'

export type EsitoCodice =
  | 'DA_COMPILARE'
  | 'COMPILATO'
  | 'GIA_COMPILATO'
  | 'NON_NEL_PACCHETTO'
  | 'CODICE_NON_RICAVABILE'
  | 'DISCORDANTE'
  | 'ANNULLATO'
  | 'FIRMATO'
  | 'TRASMESSO_RENTRI'
  | 'ERRORE'
  | 'NON_ELABORATO'

export interface RigaCodice {
  readonly firId: string
  readonly firNumber: string | null
  readonly esito: EsitoCodice
  readonly valorePrecedente: string | null
  /** Solo per cio' che si scrive (`DA_COMPILARE`) o si e' scritto (`COMPILATO`). */
  readonly valoreNuovo: string | null
  /** Solo per `ERRORE`: codice Prisma/SQLSTATE o nome dell'errore, mai il messaggio. */
  readonly causa?: string
}

/** `IN_CORSO` e' l'elenco salvato prima della prima scrittura. */
export type StatoRapporto = 'VERIFICA' | 'IN_CORSO' | 'COMPLETATO' | 'INTERROTTO'

export interface RapportoCodici {
  readonly stato: StatoRapporto
  readonly applicato: boolean
  readonly tenantId: string
  readonly archivio: string
  /** FIR importati col codice vuoto trovati in questo giro. */
  readonly senzaCodice: number
  readonly conteggi: Readonly<Partial<Record<EsitoCodice, number>>>
  readonly righe: readonly RigaCodice[]
}

/** Tabelle che legano un FIR a RENTRI per `fir_id`: una riga in una qualsiasi esclude il FIR. */
const TABELLE_LEGAME_RENTRI = [
  'rentri_numeri_vidimati',
  'rentri_sync_logs',
  'fir_allegati_rentri',
  'fir_sessioni_firma_rentri',
  'fir_eventi_rentri',
  'fir_destinatari_successivi',
  'fir_xfir_rentri',
  'fir_copie_rentri',
  'fir_trasmissioni_rentri',
  'fir_copie_cartacee_rentri',
  'rentri_copie_cartacee_differite',
] as const

/** Vero se `f` (la riga di `firs`) ha un qualsiasi legame con RENTRI, anche solo proposto o tentato. */
const LEGAME_RENTRI = [
  'f.rentri_numero_fir IS NOT NULL',
  'f.rentri_numero_fir_proposto IS NOT NULL',
  'f.rentri_stato_formulario IS NOT NULL',
  'f.rentri_transazione_id IS NOT NULL',
  'f.rentri_transazione_in_attesa IS NOT NULL',
  "f.rentri_sync_status::text <> 'PENDING'",
  'f.rentri_trasbordo_origine_fir_id IS NOT NULL',
  'EXISTS (SELECT 1 FROM firs x WHERE x.rentri_trasbordo_origine_fir_id = f.id)',
  ...TABELLE_LEGAME_RENTRI.map(t => `EXISTS (SELECT 1 FROM ${t} x WHERE x.fir_id = f.id)`),
].join(' OR ')

interface RigaFir {
  id: string
  legacy_key: string
  fir_number: string | null
  status: string
  operazione: string | null
  codice: string | null
  versione: number
  firmato: boolean
  trasmesso: boolean
  rentri_stato: string | null
}

/** Con `firId` legge quella sola riga. Il lock va preso PRIMA, con un'istruzione a se' (v. `compila`). */
async function leggiFir(tx: Tx, tenantId: string, firId?: string): Promise<RigaFir[]> {
  const select = `
    SELECT f.id::text AS id, f.legacy_key, f.fir_number, f.status::text AS status,
           f.waste_operation_type::text AS operazione, f.waste_operation_code AS codice, f.versione,
           EXISTS (SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id) AS firmato,
           (${LEGAME_RENTRI}) AS trasmesso,
           f.rentri_stato_formulario::text AS rentri_stato
      FROM firs f
     WHERE f.tenant_id = $1::uuid AND f.import_source = 'LEGACY'`
  return firId === undefined
    ? await tx.$queryRawUnsafe<RigaFir[]>(
        `${select} AND btrim(coalesce(f.waste_operation_code, '')) = '' ORDER BY f.legacy_key`,
        tenantId
      )
    : await tx.$queryRawUnsafe<RigaFir[]>(
        `${select} AND f.id = $2::uuid`,
        tenantId,
        firId
      )
}

function decidi(f: RigaFir, record: RecordFir | undefined): EsitoCodice {
  if (
    firAnnullato({
      id: f.id,
      firNumber: f.fir_number,
      status: f.status,
      rentriStatoFormulario: f.rentri_stato,
    })
  )
    return 'ANNULLATO'
  if (f.firmato) return 'FIRMATO'
  if (f.trasmesso) return 'TRASMESSO_RENTRI'
  if (!record) return 'NON_NEL_PACCHETTO'
  const codice = record.codiceOperazione
  if (!codice) return 'CODICE_NON_RICAVABILE'
  const tipo = codice.startsWith('R') ? 'RECOVERY' : 'DISPOSAL'
  if (
    record.firNumber !== f.fir_number ||
    record.operazione !== f.operazione ||
    tipo !== f.operazione
  )
    return 'DISCORDANTE'
  return 'DA_COMPILARE'
}

export interface RichiestaCompletamento {
  readonly tenantId: string
  readonly pacchetto: PacchettoAperto
  readonly applica: boolean
  /** In applica, con l'elenco di cio' che sta per cambiare: se lancia, non si scrive nulla. */
  readonly primaDiScrivere?: (piano: RapportoCodici) => void
  /** Letta prima di ogni FIR: `true` ferma il giro. */
  readonly interrotto?: () => boolean
}

export async function completaCodiciFir(
  prisma: PrismaService,
  r: RichiestaCompletamento
): Promise<RapportoCodici> {
  const record = new Map<string, RecordFir>()
  // Tutto il pacchetto si rivalida prima di toccare il database: una riga non valida lo rifiuta.
  for await (const riga of r.pacchetto.leggi('FIR', 'fir')) {
    const v = validaRecordFir(riga.record, r.pacchetto.mappa)
    record.set(v.legacyKey, v)
  }

  return await TenantContext.run({ tenantId: r.tenantId }, async () => {
    const vuoti = await prisma.$transaction(async (tx: Tx) => {
      await tx.$executeRaw`SET LOCAL transaction_read_only = on`
      return await leggiFir(tx, r.tenantId)
    })

    const righe: RigaCodice[] = vuoti.map(f => {
      const trovato = record.get(f.legacy_key)
      const esito = decidi(f, trovato)
      return {
        firId: f.id,
        firNumber: f.fir_number,
        esito,
        valorePrecedente: f.codice,
        valoreNuovo: esito === 'DA_COMPILARE' ? trovato!.codiceOperazione! : null,
      }
    })
    const rapporto = (stato: StatoRapporto): RapportoCodici => {
      const conteggi: Partial<Record<EsitoCodice, number>> = {}
      for (const x of righe) conteggi[x.esito] = (conteggi[x.esito] ?? 0) + 1
      return {
        stato,
        applicato: r.applica,
        tenantId: r.tenantId,
        archivio: r.pacchetto.manifest.archivio,
        senzaCodice: vuoti.length,
        conteggi,
        righe: [...righe],
      }
    }
    if (!r.applica) return rapporto('VERIFICA')

    r.primaDiScrivere?.(rapporto('IN_CORSO'))
    let fermo = false
    let databaseCaduto = false
    for (const [i, riga] of righe.entries()) {
      if (riga.esito !== 'DA_COMPILARE') continue
      fermo ||= databaseCaduto || (r.interrotto?.() ?? false)
      let causa: string | undefined
      let esito: EsitoCodice = 'NON_ELABORATO'
      if (!fermo) {
        try {
          esito = await prisma.$transaction((tx: Tx) =>
            compila(tx, r, riga.firId, record.get(vuoti[i].legacy_key)!)
          )
        } catch (e) {
          // La transazione della riga e' annullata: si segnala e si prosegue, se il database c'e'.
          esito = 'ERRORE'
          causa = causaDi(e)
          databaseCaduto = !(await risponde(prisma))
        }
      }
      righe[i] = {
        ...riga,
        esito,
        valoreNuovo: esito === 'COMPILATO' ? riga.valoreNuovo : null,
        ...(causa && { causa }),
      }
    }
    fermo ||= databaseCaduto
    return rapporto(fermo ? 'INTERROTTO' : 'COMPLETATO')
  })
}

function causaDi(errore: unknown): string {
  const e = errore as { code?: string; meta?: { code?: string }; name?: string }
  return [e?.code, e?.meta?.code].filter(Boolean).join('/') || (e?.name ?? 'sconosciuta')
}

const risponde = (prisma: PrismaService): Promise<boolean> =>
  prisma.$queryRaw`SELECT 1`.then(
    () => true,
    () => false
  )

async function compila(
  tx: Tx,
  r: RichiestaCompletamento,
  firId: string,
  record: RecordFir
): Promise<EsitoCodice> {
  // Due istruzioni: in READ COMMITTED, dopo l'attesa del lock le sottoquery della STESSA istruzione
  // vedono ancora lo snapshot di prima, e una firma chiusa nel frattempo non si vedrebbe.
  await tx.$queryRaw`
    SELECT id FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${r.tenantId}::uuid
    FOR NO KEY UPDATE`
  const [f] = await leggiFir(tx, r.tenantId, firId)
  if (!f || (f.codice ?? '').trim() !== '') return 'GIA_COMPILATO'
  const esito = decidi(f, record)
  if (esito !== 'DA_COMPILARE') return esito
  const codice = record.codiceOperazione!
  await tx.$executeRaw`
    UPDATE firs SET waste_operation_code = ${codice}, versione = versione + 1, updated_at = now()
     WHERE id = ${firId}::uuid AND tenant_id = ${r.tenantId}::uuid`
  await tx.activityLog.create({
    data: {
      tenantId: r.tenantId,
      firId,
      action: 'FIR_CODICE_OPERAZIONE_COMPLETATO',
      description: 'Codice R/D del FIR importato completato dal pacchetto di import',
      metadata: {
        codice,
        versionePrecedente: f.versione,
        archivio: r.pacchetto.manifest.archivio,
        hashPacchetto: r.pacchetto.hashManifest,
      },
    },
  })
  return 'COMPILATO'
}
