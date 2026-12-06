/**
 * Fasi dell'ambito CONTRATTI (pezzo I12b): `clienti`, `contratti`, `elenchi`, `righe`. SQL parametrizzato;
 * `ON CONFLICT` sul solo bersaglio della chiave legacy, cosi' un conflitto su un ALTRO unico (numero del
 * contratto, codice del cliente, codice dell'elenco) fa FALLIRE il blocco invece di sparire.
 *
 * REGOLE:
 *  - condizioni di pagamento, registri IVA, categorie e tipi del contratto, codici IVA e codifiche delle
 *    righe si risolvono per CODICE nell'azienda; se uno non esiste il blocco fallisce con un errore senza
 *    dati. L'import NON crea mai nessuno di questi codici (nessun `INSERT` su quelle tabelle in questo file:
 *    lo prova la spec);
 *  - il cliente e' la ditta importata dalle anagrafiche (I4): la sede legale `ditta|C|<COD>|SL` dice
 *    quale. Se la ditta ha gia' un cliente (creato a mano o da un lotto precedente) si usa quello, senza
 *    scriverne un altro. Una sede mancante ferma il blocco: prima vanno caricate le ANAGRAFICHE;
 *  - le righe citano l'addebito importato in I12a per chiave legacy (`ditta|ADD|<codice>`): un addebito
 *    mancante ferma il blocco, mai un addebito indovinato per codice;
 *  - il CER di una riga `CER` si cerca nel catalogo (l'asterisco lo decide lui); assente = blocco fermo;
 *  - le righe gia' importate con la stessa chiave si saltano e i loro figli (scaglioni, scadenze, marcatori)
 *    non si toccano: la riesecuzione e' idempotente;
 *  - i marcatori del pregresso sono scritti con la riga, senza documento (`import_source` valorizzato):
 *    «fatturato fuori da WasteFlow». Stesso unico dei marcatori veri `(tenant, riga, tipo, chiave)`;
 *  - importi come stringhe decimali convertite in `numeric` dal database: nessun `number`.
 */
import { ordinaPeriodi } from '../../../domain/contratti-cliente/periodi-fatturazione'
import { tipologiaDaCer } from '../../../domain/listino/riga-addebito'
import { chiaveMarcatore } from '../../../domain/migrazione/chiavi-legacy'
import { cerNelCatalogo, type LettoreCatalogoCer } from '../../registro/cer-catalogo'
import type {
  RecordClienteContratto,
  RecordContrattoImport,
  RecordElencoImport,
  RecordRigaImport,
} from '../pacchetto/record-contratti'
import { ErroreSenzaDati } from './errori'
import type { ContestoBlocco, InserisciBlocco, Tx } from './tipi'

export class ClienteSenzaAnagraficaError extends ErroreSenzaDati {
  constructor() {
    super(
      "la sede legale importata di un cliente non esiste nell'azienda: vanno caricate prima le ANAGRAFICHE"
    )
    this.name = 'ClienteSenzaAnagraficaError'
  }
}
export class CodiceContrattoNonMappatoError extends ErroreSenzaDati {
  constructor() {
    super(
      "una condizione di pagamento, un registro IVA, una categoria o un tipo di contratto della mappa non esiste nell'azienda: " +
        "l'import non ne crea, va aggiunto prima del caricamento (o corretta la mappa)"
    )
    this.name = 'CodiceContrattoNonMappatoError'
  }
}
export class RiferimentoPadreMancanteError extends ErroreSenzaDati {
  constructor(cosa: 'cliente' | 'contratto' | 'elenco') {
    super(
      `il ${cosa} a cui si riferisce la riga non e' stato importato: le fasi vanno caricate nell'ordine`
    )
    this.name = 'RiferimentoPadreMancanteError'
  }
}
export class MarcatoreFuoriContrattoError extends ErroreSenzaDati {
  constructor() {
    super(
      'un marcatore del pregresso (periodo del canone) cade fuori dalle date del contratto: il pacchetto e alterato o la data del contratto e cambiata'
    )
    this.name = 'MarcatoreFuoriContrattoError'
  }
}
export class AddebitoNonImportatoError extends ErroreSenzaDati {
  constructor() {
    super(
      "un addebito citato da una riga non e' stato importato: va caricato prima l'ambito ADDEBITI (l'import non ne crea)"
    )
    this.name = 'AddebitoNonImportatoError'
  }
}
export class CodiceRigaNonMappatoError extends ErroreSenzaDati {
  constructor() {
    super(
      "un codice IVA o una codifica di una riga della mappa non esiste nell'azienda e la riga non puo' prenderlo dall'addebito: " +
        "l'import non ne crea, va aggiunto prima del caricamento (o corretta la mappa)"
    )
    this.name = 'CodiceRigaNonMappatoError'
  }
}
export class CerRigaNonInCatalogoError extends ErroreSenzaDati {
  constructor() {
    super('il codice CER di una riga non e nel catalogo')
    this.name = 'CerRigaNonInCatalogoError'
  }
}

const mappaDa = (righe: ReadonlyArray<{ id: string; chiave: string }>): Map<string, string> =>
  new Map(righe.map(r => [r.chiave, r.id]))

// ---------------------------------------------------------------------------------------------
// clienti
// ---------------------------------------------------------------------------------------------

/** Cliente (id) di una ditta importata, per chiave del cliente `ditta|C|<COD>`: via sede legale e ditta. */
export async function clientiPerChiave(
  tx: Tx,
  tenantId: string,
  chiavi: readonly string[]
): Promise<Map<string, string>> {
  if (chiavi.length === 0) return new Map()
  const sedi = chiavi.map(k => `${k}|SL`)
  const trovati = await tx.$queryRaw<Array<{ id: string; chiave: string }>>`
    SELECT c."id"::text AS id, regexp_replace(s."legacy_key", '\\|SL$', '') AS chiave
    FROM "sedi_ditte" s JOIN "clienti" c ON c."ditta_id" = s."ditta_id" AND c."tenant_id" = s."tenant_id"
    WHERE s."tenant_id" = ${tenantId}::uuid AND s."import_source" = 'LEGACY'
      AND s."legacy_key" = ANY(${sedi}::text[])`
  return mappaDa(trovati)
}

export const inserisciClientiContratti: InserisciBlocco<RecordClienteContratto> = async (
  tx: Tx,
  righe: readonly RecordClienteContratto[],
  c: ContestoBlocco
): Promise<number> => {
  if (righe.length === 0) return 0
  const sedi = await tx.$queryRaw<Array<{ chiave: string; sedeId: string; dittaId: string }>>`
    SELECT "legacy_key" AS chiave, "id"::text AS "sedeId", "ditta_id"::text AS "dittaId"
    FROM "sedi_ditte"
    WHERE "tenant_id" = ${c.tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${righe.map(r => r.sedeKey)}::text[])`
  const perSede = new Map(sedi.map(s => [s.chiave, s]))
  let inserite = 0
  for (const r of righe) {
    const sede = perSede.get(r.sedeKey)
    if (sede === undefined) throw new ClienteSenzaAnagraficaError()
    // La ditta ha gia' un cliente (a mano o di un lotto precedente): si usa quello, non se ne scrive un altro.
    const esistente = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"::text AS id FROM "clienti"
      WHERE "tenant_id" = ${c.tenantId}::uuid AND "ditta_id" = ${sede.dittaId}::uuid`
    if (esistente.length > 0) continue
    const esito = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "clienti"
        ("tenant_id", "ditta_id", "sede_id", "codice", "attivo", "updated_at",
         "import_source", "legacy_key", "lotto_import_id")
      VALUES
        (${c.tenantId}::uuid, ${sede.dittaId}::uuid, ${sede.sedeId}::uuid, ${r.codice}, true, now(),
         'LEGACY', ${r.legacyKey}, ${c.lottoId}::uuid)
      ON CONFLICT ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL
      DO NOTHING
      RETURNING "id"::text AS id`
    if (esito.length > 0) inserite++
  }
  return inserite
}

// ---------------------------------------------------------------------------------------------
// contratti
// ---------------------------------------------------------------------------------------------

async function idPerCodice(
  tx: Tx,
  tenantId: string,
  tabella: 'condizioni_pagamento' | 'registri_iva',
  codici: ReadonlySet<string>
): Promise<Map<string, string>> {
  if (codici.size === 0) return new Map()
  const lista = [...codici]
  const trovati =
    tabella === 'condizioni_pagamento'
      ? await tx.$queryRaw<Array<{ id: string; codice: string }>>`
          SELECT "id"::text AS id, "codice" FROM "condizioni_pagamento"
          WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${lista}::text[])`
      : await tx.$queryRaw<Array<{ id: string; codice: string }>>`
          SELECT "id"::text AS id, "codice" FROM "registri_iva"
          WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${lista}::text[])`
  if (trovati.length !== lista.length) throw new CodiceContrattoNonMappatoError()
  return new Map(trovati.map(t => [t.codice, t.id]))
}

async function codificheContratto(
  tx: Tx,
  tenantId: string,
  genere: 'CATEGORIA' | 'TIPO',
  codici: ReadonlySet<string>
): Promise<Map<string, string>> {
  if (codici.size === 0) return new Map()
  const lista = [...codici]
  const trovati = await tx.$queryRaw<Array<{ id: string; codice: string }>>`
    SELECT "id"::text AS id, "codice" FROM "codifiche_contratto"
    WHERE "tenant_id" = ${tenantId}::uuid AND "genere" = ${genere}::"genere_codifica_contratto"
      AND "codice" = ANY(${lista}::text[])`
  if (trovati.length !== lista.length) throw new CodiceContrattoNonMappatoError()
  return new Map(trovati.map(t => [t.codice, t.id]))
}

const distinti = (valori: ReadonlyArray<string | null>): Set<string> =>
  new Set(valori.filter((v): v is string => v !== null))

export const inserisciContrattiImport: InserisciBlocco<RecordContrattoImport> = async (
  tx: Tx,
  righe: readonly RecordContrattoImport[],
  c: ContestoBlocco
): Promise<number> => {
  if (righe.length === 0) return 0
  const clienti = await clientiPerChiave(tx, c.tenantId, [
    ...new Set(righe.flatMap(r => [r.clienteKey, r.clienteFatturazioneKey ?? r.clienteKey])),
  ])
  const condizioni = await idPerCodice(
    tx,
    c.tenantId,
    'condizioni_pagamento',
    distinti(righe.map(r => r.condizionePagamento))
  )
  const registri = await idPerCodice(
    tx,
    c.tenantId,
    'registri_iva',
    distinti(righe.map(r => r.registroIva))
  )
  const categorie = await codificheContratto(
    tx,
    c.tenantId,
    'CATEGORIA',
    distinti(righe.map(r => r.categoria))
  )
  const tipi = await codificheContratto(tx, c.tenantId, 'TIPO', distinti(righe.map(r => r.tipo)))

  let inserite = 0
  for (const r of righe) {
    const clienteId = clienti.get(r.clienteKey)
    const fatturazioneId =
      r.clienteFatturazioneKey === null ? null : (clienti.get(r.clienteFatturazioneKey) ?? null)
    if (clienteId === undefined || (r.clienteFatturazioneKey !== null && fatturazioneId === null)) {
      throw new RiferimentoPadreMancanteError('cliente')
    }
    const esito = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "contratti_cliente"
        ("tenant_id", "numero", "descrizione", "stato", "data_inizio", "data_fine", "data_stipula",
         "cliente_id", "cliente_fatturazione_id", "categoria_id", "tipo_id", "condizione_pagamento_id",
         "registro_iva_id", "annotazioni", "ritenuta_percentuale", "rinnovo_automatico", "codice_rinnovo",
         "soglia_dal", "soglia_importo", "soglia_iva_esclusa", "commessa", "validita_quantita",
         "validita_unita", "incremento_istat", "motivo_annullo", "annullato_il", "updated_at",
         "import_source", "legacy_key", "lotto_import_id")
      VALUES
        (${c.tenantId}::uuid, ${r.numero}, ${r.descrizione}, ${r.stato}::"stato_contratto_cliente",
         ${r.dataInizio}::date, ${r.dataFine}::date, ${r.dataStipula}::date,
         ${clienteId}::uuid, ${fatturazioneId}::uuid,
         ${r.categoria === null ? null : (categorie.get(r.categoria) ?? null)}::uuid,
         ${r.tipo === null ? null : (tipi.get(r.tipo) ?? null)}::uuid,
         ${r.condizionePagamento === null ? null : (condizioni.get(r.condizionePagamento) ?? null)}::uuid,
         ${r.registroIva === null ? null : (registri.get(r.registroIva) ?? null)}::uuid,
         ${[...r.annotazioni]}::varchar(45)[], ${r.ritenutaPercentuale}::numeric, ${r.rinnovoAutomatico},
         ${r.codiceRinnovo}, ${r.sogliaDal}::date, ${r.sogliaImporto}::numeric, ${r.sogliaIvaEsclusa},
         ${r.commessa}, ${r.validitaQuantita}::int, ${r.validitaUnita}, ${r.incrementoIstat},
         ${r.motivoAnnullo}, ${r.stato === 'ANNULLATO' ? (r.dataFine ?? r.dataInizio) : null}::date::timestamp, now(),
         'LEGACY', ${r.legacyKey}, ${c.lottoId}::uuid)
      ON CONFLICT ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL
      DO NOTHING
      RETURNING "id"::text AS id`
    if (esito.length === 0) continue
    inserite++
    const contrattoId = esito[0].id
    let ordine = 0
    for (const p of ordinaPeriodi(r.periodi.map(x => ({ ...x })))) {
      ordine++
      await tx.$executeRaw`
        INSERT INTO "periodi_fatturazione_cliente"
          ("tenant_id", "contratto_id", "ordine", "giorno_inizio", "mese_inizio", "giorno_fine", "mese_fine")
        VALUES
          (${c.tenantId}::uuid, ${contrattoId}::uuid, ${ordine}, ${p.giornoInizio}, ${p.meseInizio},
           ${p.giornoFine}, ${p.meseFine})`
    }
  }
  return inserite
}

// ---------------------------------------------------------------------------------------------
// elenchi
// ---------------------------------------------------------------------------------------------

export async function contrattiPerChiave(
  tx: Tx,
  tenantId: string,
  chiavi: readonly string[]
): Promise<Map<string, string>> {
  if (chiavi.length === 0) return new Map()
  const trovati = await tx.$queryRaw<Array<{ id: string; chiave: string }>>`
    SELECT "id"::text AS id, "legacy_key" AS chiave FROM "contratti_cliente"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${[...chiavi]}::text[])`
  return mappaDa(trovati)
}

export const inserisciElenchiImport: InserisciBlocco<RecordElencoImport> = async (
  tx: Tx,
  righe: readonly RecordElencoImport[],
  c: ContestoBlocco
): Promise<number> => {
  if (righe.length === 0) return 0
  const contratti = await contrattiPerChiave(tx, c.tenantId, [
    ...new Set(righe.map(r => r.contrattoKey)),
  ])
  let inserite = 0
  for (const r of righe) {
    const contrattoId = contratti.get(r.contrattoKey)
    if (contrattoId === undefined) throw new RiferimentoPadreMancanteError('contratto')
    const esito = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "elenchi_addebiti"
        ("tenant_id", "contratto_id", "codice", "descrizione", "nota1", "nota2", "predefinito",
         "updated_at", "import_source", "legacy_key", "lotto_import_id")
      VALUES
        (${c.tenantId}::uuid, ${contrattoId}::uuid, ${r.codice}, ${r.descrizione}, ${r.nota1},
         ${r.nota2}, ${r.predefinito}, now(), 'LEGACY', ${r.legacyKey}, ${c.lottoId}::uuid)
      ON CONFLICT ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL
      DO NOTHING
      RETURNING "id"::text AS id`
    if (esito.length > 0) inserite++
  }
  return inserite
}

// ---------------------------------------------------------------------------------------------
// righe
// ---------------------------------------------------------------------------------------------

const ditta = (chiave: string): string => chiave.slice(0, 4)

interface RiferimentiRighe {
  readonly elenchi: ReadonlyMap<string, string>
  readonly addebiti: ReadonlyMap<string, { id: string; codiceIvaId: string | null }>
  readonly iva: ReadonlyMap<string, string>
  readonly codifiche: ReadonlyMap<string, string>
}

export async function risolviRiferimentiRighe(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordRigaImport[]
): Promise<RiferimentiRighe> {
  const chiaviElenco = [...new Set(righe.map(r => r.elencoKey))]
  const elencoTrovati = await tx.$queryRaw<Array<{ id: string; chiave: string }>>`
    SELECT "id"::text AS id, "legacy_key" AS chiave FROM "elenchi_addebiti"
    WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
      AND "legacy_key" = ANY(${chiaviElenco}::text[])`
  const chiaviAddebito = [
    ...new Set(
      righe
        .filter(r => r.addebitoCodice !== null)
        .map(r => `${ditta(r.legacyKey)}|ADD|${r.addebitoCodice}`)
    ),
  ]
  const addebitiTrovati =
    chiaviAddebito.length === 0
      ? []
      : await tx.$queryRaw<Array<{ id: string; chiave: string; codiceIvaId: string | null }>>`
          SELECT "id"::text AS id, "legacy_key" AS chiave, "codice_iva_id"::text AS "codiceIvaId"
          FROM "addebiti"
          WHERE "tenant_id" = ${tenantId}::uuid AND "import_source" = 'LEGACY'
            AND "legacy_key" = ANY(${chiaviAddebito}::text[])`
  if (addebitiTrovati.length !== chiaviAddebito.length) throw new AddebitoNonImportatoError()

  const codiciIva = [...distinti(righe.map(r => r.codiceIva))]
  const ivaTrovati =
    codiciIva.length === 0
      ? []
      : await tx.$queryRaw<Array<{ id: string; codice: string }>>`
          SELECT "id"::text AS id, "codice" FROM "codici_iva"
          WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${codiciIva}::text[])`
  if (ivaTrovati.length !== codiciIva.length) throw new CodiceRigaNonMappatoError()

  const codifiche = new Map<string, string>()
  for (const genere of ['CATEGORIA', 'CENTRO_RICAVO'] as const) {
    const codici = [
      ...distinti(righe.map(r => (genere === 'CATEGORIA' ? r.categoria : r.centroRicavo))),
    ]
    if (codici.length === 0) continue
    const trovate = await tx.$queryRaw<Array<{ id: string; codice: string }>>`
      SELECT "id"::text AS id, "codice" FROM "codifiche_addebito"
      WHERE "tenant_id" = ${tenantId}::uuid AND "genere" = ${genere}::"genere_codifica_addebito"
        AND "codice" = ANY(${codici}::text[])`
    if (trovate.length !== codici.length) throw new CodiceRigaNonMappatoError()
    for (const t of trovate) codifiche.set(`${genere}|${t.codice}`, t.id)
  }
  return {
    elenchi: mappaDa(elencoTrovati),
    addebiti: new Map(
      addebitiTrovati.map(a => [a.chiave, { id: a.id, codiceIvaId: a.codiceIvaId }])
    ),
    iva: new Map(ivaTrovati.map(t => [t.codice, t.id])),
    codifiche,
  }
}

export const inserisciRigheImport: InserisciBlocco<RecordRigaImport> = async (
  tx: Tx,
  righe: readonly RecordRigaImport[],
  c: ContestoBlocco
): Promise<number> => {
  if (righe.length === 0) return 0
  const rif = await risolviRiferimentiRighe(tx, c.tenantId, righe)
  let inserite = 0
  for (const r of righe) {
    const elencoId = rif.elenchi.get(r.elencoKey)
    if (elencoId === undefined) throw new RiferimentoPadreMancanteError('elenco')
    const addebito =
      r.addebitoCodice === null
        ? null
        : rif.addebiti.get(`${ditta(r.legacyKey)}|ADD|${r.addebitoCodice}`)
    if (r.addebitoCodice !== null && addebito === undefined) throw new AddebitoNonImportatoError()
    // IVA: quella della riga, altrimenti quella dell'addebito; se mancano entrambe il blocco si ferma.
    const codiceIvaId =
      r.codiceIva !== null ? (rif.iva.get(r.codiceIva) ?? null) : (addebito?.codiceIvaId ?? null)
    if (codiceIvaId === null) throw new CodiceRigaNonMappatoError()

    let cerCode: string | null = null
    let tipologia: string | null = null
    if (r.cerCifre !== null) {
      const canonico = `${r.cerCifre.slice(0, 2)} ${r.cerCifre.slice(2, 4)} ${r.cerCifre.slice(4)}`
      cerCode = await cerNelCatalogo(tx as unknown as LettoreCatalogoCer, canonico)
      if (cerCode === null) throw new CerRigaNonInCatalogoError()
      tipologia = tipologiaDaCer(cerCode)
    }
    const categoriaId =
      r.categoria === null ? null : (rif.codifiche.get(`CATEGORIA|${r.categoria}`) ?? null)
    const centroId =
      r.centroRicavo === null
        ? null
        : (rif.codifiche.get(`CENTRO_RICAVO|${r.centroRicavo}`) ?? null)

    const esito = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "righe_addebito"
        ("tenant_id", "elenco_id", "tipo", "cer_code", "addebito_id", "riferimento", "tipo_quantita",
         "quantita_fissa", "unita_misura", "prezzo", "prezzo_speciale", "sconto", "provvigione",
         "tipo_provvigione", "codice_iva_id", "tipologia_rifiuto", "stato_fisico", "operazione",
         "categoria_id", "centro_ricavo_id", "applica_a", "condizioni_riferite", "condizione",
         "minimo_fatturabile", "minimo_per_categoria", "riferimento_giorno", "riferimento_mese",
         "updated_at", "import_source", "legacy_key", "lotto_import_id")
      VALUES
        (${c.tenantId}::uuid, ${elencoId}::uuid, ${r.tipo}, ${cerCode}, ${addebito?.id ?? null}::uuid,
         ${r.riferimento}, ${r.tipoQuantita}::"tipo_quantita_addebito", ${r.quantitaFissa}::numeric,
         ${r.unitaMisura}, ${r.prezzo}::numeric, ${r.prezzoSpeciale}, ${r.sconto}, ${r.provvigione},
         ${r.tipoProvvigione}::"tipo_provvigione", ${codiceIvaId}::uuid,
         ${tipologia}::"tipologia_rifiuto_addebito", ${r.statoFisico}, ${r.operazione},
         ${categoriaId}::uuid, ${centroId}::uuid, ${r.applicaA}::"applica_prezzo_speciale",
         ${r.condizioniRiferite}, ${r.condizione}::int, ${r.minimoFatturabile}::numeric,
         ${r.minimoPerCategoria}, ${r.riferimentoGiorno}::int, ${r.riferimentoMese}::int,
         now(), 'LEGACY', ${r.legacyKey}, ${c.lottoId}::uuid)
      ON CONFLICT ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL
      DO NOTHING
      RETURNING "id"::text AS id`
    if (esito.length === 0) continue
    inserite++
    const rigaId = esito[0].id
    for (const s of r.scaglioni) {
      await tx.$executeRaw`
        INSERT INTO "scaglioni_riga_addebito"
          ("tenant_id", "riga_id", "ordine", "fino_a", "prezzo", "sconto", "provvigione", "tipo_calcolo")
        VALUES
          (${c.tenantId}::uuid, ${rigaId}::uuid, ${s.ordine}, ${s.finoA}::numeric, ${s.prezzo}::numeric,
           ${s.sconto}, ${s.provvigione}, ${s.tipoCalcolo})`
    }
    for (const s of r.scadenze) {
      await tx.$executeRaw`
        INSERT INTO "scadenze_riga_addebito" ("tenant_id", "riga_id", "ordine", "giorno", "mese", "anno")
        VALUES (${c.tenantId}::uuid, ${rigaId}::uuid, ${s.ordine}, ${s.giorno}, ${s.mese}, ${s.anno}::smallint)`
    }
    // Pregresso gia' fatturato: nessun documento, la provenienza dice «fuori da WasteFlow».
    if (r.marcatori.some(m => m.tipo === 'PERIODO_CANONE')) {
      // Un canone «gia' fatturato» fuori dalle date del contratto sopprimerebbe fatture legittime.
      const [date] = await tx.$queryRaw<Array<{ dal: string; al: string | null }>>`
        SELECT c."data_inizio"::text AS dal, c."data_fine"::text AS al
        FROM "elenchi_addebiti" e
        JOIN "contratti_cliente" c ON c."id" = e."contratto_id" AND c."tenant_id" = e."tenant_id"
        WHERE e."id" = ${elencoId}::uuid AND e."tenant_id" = ${c.tenantId}::uuid`
      for (const m of r.marcatori) {
        if (m.tipo !== 'PERIODO_CANONE') continue
        const [dal, al] = m.chiaveCompetenza.split('/')
        if (date === undefined || dal < date.dal || (date.al !== null && al > date.al)) {
          throw new MarcatoreFuoriContrattoError()
        }
      }
    }
    for (const m of r.marcatori) {
      const numero = Number(r.legacyKey.split('|')[2])
      const chiave = chiaveMarcatore(ditta(r.legacyKey), numero, m.tipo, m.chiaveCompetenza)
      await tx.$executeRaw`
        INSERT INTO "marcatori_addebiti_fatturati"
          ("tenant_id", "riga_addebito_id", "tipo", "chiave_competenza", "import_source", "legacy_key",
           "lotto_import_id")
        VALUES
          (${c.tenantId}::uuid, ${rigaId}::uuid, ${m.tipo}::"tipo_marcatore_addebito",
           ${m.chiaveCompetenza}, 'LEGACY', ${chiave}, ${c.lottoId}::uuid)`
    }
  }
  return inserite
}
