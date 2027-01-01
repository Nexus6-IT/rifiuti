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

export interface RigaCodice {
  readonly firId: string
  readonly firNumber: string | null
  readonly esito: EsitoCodice
  readonly codice: string | null
}

export interface RapportoCodici {
  readonly applicato: boolean
  readonly tenantId: string
  readonly archivio: string
  /** FIR importati col codice vuoto trovati in questo giro. */
  readonly senzaCodice: number
  readonly conteggi: Readonly<Partial<Record<EsitoCodice, number>>>
  readonly righe: readonly RigaCodice[]
}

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

/** Con `firId` legge quella sola riga e la blocca. */
async function leggiFir(tx: Tx, tenantId: string, firId?: string): Promise<RigaFir[]> {
  const select = `
    SELECT f.id::text AS id, f.legacy_key, f.fir_number, f.status::text AS status,
           f.waste_operation_type::text AS operazione, f.waste_operation_code AS codice, f.versione,
           EXISTS (SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id) AS firmato,
           (f.rentri_numero_fir IS NOT NULL OR f.rentri_stato_formulario IS NOT NULL
             OR f.rentri_transazione_id IS NOT NULL OR f.rentri_transazione_in_attesa IS NOT NULL
             OR f.rentri_sync_status::text <> 'PENDING') AS trasmesso,
           f.rentri_stato_formulario::text AS rentri_stato
      FROM firs f
     WHERE f.tenant_id = $1::uuid AND f.import_source = 'LEGACY'`
  return firId === undefined
    ? await tx.$queryRawUnsafe<RigaFir[]>(
        `${select} AND btrim(coalesce(f.waste_operation_code, '')) = '' ORDER BY f.legacy_key`,
        tenantId
      )
    : await tx.$queryRawUnsafe<RigaFir[]>(
        `${select} AND f.id = $2::uuid FOR NO KEY UPDATE OF f`,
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

    const righe: RigaCodice[] = []
    for (const f of vuoti) {
      const trovato = record.get(f.legacy_key)
      let esito = decidi(f, trovato)
      if (esito === 'DA_COMPILARE' && r.applica) {
        try {
          esito = await prisma.$transaction((tx: Tx) => compila(tx, r, f.id, trovato!))
        } catch {
          // La transazione della riga e' annullata: si segnala e si prosegue.
          esito = 'ERRORE'
        }
      }
      const scritto = esito === 'DA_COMPILARE' || esito === 'COMPILATO'
      righe.push({
        firId: f.id,
        firNumber: f.fir_number,
        esito,
        codice: scritto ? trovato!.codiceOperazione! : null,
      })
    }

    const conteggi: Partial<Record<EsitoCodice, number>> = {}
    for (const x of righe) conteggi[x.esito] = (conteggi[x.esito] ?? 0) + 1
    return {
      applicato: r.applica,
      tenantId: r.tenantId,
      archivio: r.pacchetto.manifest.archivio,
      senzaCodice: vuoti.length,
      conteggi,
      righe,
    }
  })
}

async function compila(
  tx: Tx,
  r: RichiestaCompletamento,
  firId: string,
  record: RecordFir
): Promise<EsitoCodice> {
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
