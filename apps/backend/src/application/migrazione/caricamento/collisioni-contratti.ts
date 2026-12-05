/**
 * Collisioni (`--verifica`) delle fasi dell'ambito CONTRATTI (I12b): solo LETTURE, restituiscono conteggi.
 * Un riferimento che manca in azienda (sede anagrafica, addebito, codice mappato, CER) e' BLOCCANTE:
 * l'import non crea mai nulla che non sia la riga stessa. I padri della stessa fase (clienti -> contratti ->
 * elenchi -> righe) non si controllano qui: arrivano dallo stesso pacchetto e li ferma il caricamento.
 */
import type {
  RecordClienteContratto,
  RecordContrattoImport,
  RecordElencoImport,
  RecordRigaImport,
} from '../pacchetto/record-contratti'
import type { Collisione } from './fasi-ambito'
import {
  CodiceContrattoNonMappatoError,
  CodiceRigaNonMappatoError,
  AddebitoNonImportatoError,
  risolviRiferimentiRighe,
} from './inserisci-contratti'
import type { Tx } from './tipi'
import { cerNelCatalogo, type LettoreCatalogoCer } from '../../registro/cer-catalogo'

function ripetute(chiavi: readonly string[]): number {
  return chiavi.length - new Set(chiavi).size
}

async function conta(promessa: Promise<Array<{ n: bigint }>>): Promise<number> {
  const [riga] = await promessa
  return Number(riga.n)
}

export async function collisioniClientiContratti(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordClienteContratto[]
) {
  const chiavi = righe.map(r => r.legacyKey)
  const sedi = righe.map(r => r.sedeKey)
  const codici = righe.map(r => r.codice)
  const out: Collisione[] = []
  const doppie = ripetute(chiavi)
  if (doppie > 0) out.push({ codice: 'DUPLICATO_NEL_PACCHETTO', conteggio: doppie })
  const trovate = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "sedi_ditte"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${sedi}::text[])`)
  if (trovate < new Set(sedi).size) {
    out.push({ codice: 'SEDE_ANAGRAFICA_INESISTENTE', conteggio: new Set(sedi).size - trovate })
  }
  // Codice cliente gia' usato da un cliente di un'ALTRA ditta: violerebbe l'unico `(tenant, codice)`.
  const occupati = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "clienti" c
    WHERE c."tenant_id" = ${tenantId}::uuid AND c."codice" = ANY(${codici}::text[])
      AND NOT EXISTS (
        SELECT 1 FROM "sedi_ditte" s
        WHERE s."tenant_id" = c."tenant_id" AND s."ditta_id" = c."ditta_id"
          AND s."import_source" = 'LEGACY' AND s."legacy_key" = ANY(${sedi}::text[]))`)
  if (occupati > 0)
    out.push({ codice: 'CODICE_CLIENTE_GIA_PRESENTE_NON_IMPORTATO', conteggio: occupati })
  const carico = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "clienti"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${chiavi}::text[])`)
  return { collisioni: out, giaCaricate: carico }
}

export async function collisioniContrattiImport(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordContrattoImport[]
) {
  const chiavi = righe.map(r => r.legacyKey)
  const numeri = righe.map(r => r.numero)
  const out: Collisione[] = []
  const doppie = ripetute(chiavi)
  if (doppie > 0) out.push({ codice: 'DUPLICATO_NEL_PACCHETTO', conteggio: doppie })
  const numeriDoppi = ripetute(numeri)
  if (numeriDoppi > 0)
    out.push({ codice: 'NUMERO_CONTRATTO_DUPLICATO_NEL_PACCHETTO', conteggio: numeriDoppi })
  const occupati = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "contratti_cliente"
    WHERE "tenant_id" = ${tenantId}::uuid AND "numero" = ANY(${numeri}::text[])
      AND ("import_source" IS DISTINCT FROM 'LEGACY' OR "legacy_key" <> ALL(${chiavi}::text[]))`)
  if (occupati > 0) {
    out.push({ codice: 'NUMERO_CONTRATTO_GIA_PRESENTE_NON_IMPORTATO', conteggio: occupati })
  }
  // Codici della mappa che non esistono in azienda.
  const cond = [
    ...new Set(righe.map(r => r.condizionePagamento).filter((v): v is string => v !== null)),
  ]
  const reg = [...new Set(righe.map(r => r.registroIva).filter((v): v is string => v !== null))]
  const cat = [...new Set(righe.map(r => r.categoria).filter((v): v is string => v !== null))]
  const tip = [...new Set(righe.map(r => r.tipo).filter((v): v is string => v !== null))]
  const mancanti =
    cond.length -
    (await conta(tx.$queryRaw`SELECT count(*)::bigint AS n FROM "condizioni_pagamento"
      WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${cond}::text[])`)) +
    (reg.length -
      (await conta(tx.$queryRaw`SELECT count(*)::bigint AS n FROM "registri_iva"
      WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${reg}::text[])`))) +
    (cat.length -
      (await conta(tx.$queryRaw`SELECT count(*)::bigint AS n FROM "codifiche_contratto"
      WHERE "tenant_id" = ${tenantId}::uuid AND "genere" = 'CATEGORIA' AND "codice" = ANY(${cat}::text[])`))) +
    (tip.length -
      (await conta(tx.$queryRaw`SELECT count(*)::bigint AS n FROM "codifiche_contratto"
      WHERE "tenant_id" = ${tenantId}::uuid AND "genere" = 'TIPO' AND "codice" = ANY(${tip}::text[])`)))
  if (mancanti > 0) out.push({ codice: 'CODICE_CONTRATTO_INESISTENTE', conteggio: mancanti })
  const carico = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "contratti_cliente"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${chiavi}::text[])`)
  return { collisioni: out, giaCaricate: carico }
}

export async function collisioniElenchiImport(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordElencoImport[]
) {
  const chiavi = righe.map(r => r.legacyKey)
  const out: Collisione[] = []
  const doppie = ripetute(chiavi)
  if (doppie > 0) out.push({ codice: 'DUPLICATO_NEL_PACCHETTO', conteggio: doppie })
  // Un elenco con lo stesso codice nello stesso contratto, non importato da questo pacchetto.
  const occupati = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "elenchi_addebiti" e
    JOIN "contratti_cliente" c ON c."id" = e."contratto_id" AND c."tenant_id" = e."tenant_id"
    WHERE e."tenant_id" = ${tenantId}::uuid AND c."import_source" = 'LEGACY'
      AND c."legacy_key" = ANY(${righe.map(r => r.contrattoKey)}::text[])
      AND (e."import_source" IS DISTINCT FROM 'LEGACY' OR e."legacy_key" <> ALL(${chiavi}::text[]))
      AND e."codice" = ANY(${righe.map(r => r.codice)}::text[])`)
  if (occupati > 0) out.push({ codice: 'ELENCO_GIA_PRESENTE_NON_IMPORTATO', conteggio: occupati })
  const carico = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "elenchi_addebiti"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${chiavi}::text[])`)
  return { collisioni: out, giaCaricate: carico }
}

export async function collisioniRigheImport(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordRigaImport[]
) {
  const chiavi = righe.map(r => r.legacyKey)
  const out: Collisione[] = []
  const doppie = ripetute(chiavi)
  if (doppie > 0) out.push({ codice: 'DUPLICATO_NEL_PACCHETTO', conteggio: doppie })
  // Gli elenchi arrivano dallo stesso pacchetto (non ancora in azienda in `--verifica`): si controllano
  // addebiti, codici IVA e codifiche, che devono esserci GIA'.
  try {
    await risolviRiferimentiRighe(
      tx,
      tenantId,
      righe.map(r => ({ ...r, elencoKey: r.elencoKey }))
    )
  } catch (e) {
    if (e instanceof AddebitoNonImportatoError) {
      out.push({ codice: 'ADDEBITO_NON_IMPORTATO', conteggio: 1 })
    } else if (
      e instanceof CodiceRigaNonMappatoError ||
      e instanceof CodiceContrattoNonMappatoError
    ) {
      out.push({ codice: 'CODICE_IVA_O_CODIFICA_INESISTENTE', conteggio: 1 })
    } else {
      throw e
    }
  }
  let cerMancanti = 0
  for (const cer of new Set(
    righe.filter(r => r.cerCifre !== null).map(r => r.cerCifre as string)
  )) {
    const canonico = `${cer.slice(0, 2)} ${cer.slice(2, 4)} ${cer.slice(4)}`
    if ((await cerNelCatalogo(tx as unknown as LettoreCatalogoCer, canonico)) === null)
      cerMancanti++
  }
  if (cerMancanti > 0) out.push({ codice: 'CER_NON_NEL_CATALOGO', conteggio: cerMancanti })
  const carico = await conta(tx.$queryRaw`
    SELECT count(*)::bigint AS n FROM "righe_addebito"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${chiavi}::text[])`)
  return { collisioni: out, giaCaricate: carico }
}
