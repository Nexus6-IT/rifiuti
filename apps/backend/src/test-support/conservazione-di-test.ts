import type { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'crypto'
import { gzipSync } from 'zlib'
import { FIR } from '../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../infrastructure/persistence/fir-prisma.repository'
import { creaDocumentoDiTest } from './fatturazione-di-test'
import { creaScenarioFatturazione } from './fatturazione-di-test'
import { partitaIvaUnica } from './anagrafiche-di-test'
import {
  aggiungiAnnotazioni,
  scenarioEsportazioni,
  type ScenarioEsportazioni,
} from './esportazioni-registro-di-prova'

/** Aiuti per gli spec Postgres della preparazione dei pacchetti (C5). Dati sintetici, scritti col proprietario. */

export const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')

export interface OpzioniConfigurazione {
  tipiAttivi?: string[]
  versamentoAttivo?: boolean
  verificata?: boolean
  /** `AAAA-MM-GG`; `null` = non impostata. */
  dataInizio?: string | null
  classi?: Record<string, string>
  conservatore?: string
  ambiente?: string
  idArchivio?: string
}

export async function creaConfigurazione(
  owner: PrismaClient,
  tenantId: string,
  o: OpzioniConfigurazione = {}
): Promise<void> {
  await owner.$executeRawUnsafe(
    `INSERT INTO configurazioni_conservazione
       (tenant_id, conservatore, ambiente, credenziali_cifrate, id_archivio, classi_documentali, tipi_attivi,
        versamento_attivo, verificata_il, data_inizio, updated_at)
     VALUES ($1::uuid, $2, $3, 'iv:tag:ct', $4, $5::jsonb, $6::text[], $7::boolean,
        CASE WHEN $8::boolean THEN now() ELSE NULL END, $9::date, now())`,
    tenantId,
    o.conservatore ?? 'fake',
    o.ambiente ?? 'TEST',
    o.idArchivio ?? 'ARCHIVIO-0',
    JSON.stringify(o.classi ?? { REGISTRO: 'CL-REG', FIR: 'CL-FIR', FATTURA: 'CL-FAT' }),
    o.tipiAttivi ?? ['REGISTRO', 'FIR', 'FATTURA'],
    o.versamentoAttivo ?? true,
    o.verificata ?? true,
    o.dataInizio === undefined ? '2026-01-01' : o.dataInizio
  )
}

export async function impostaCodiceFiscale(
  owner: PrismaClient,
  tenantId: string,
  codiceFiscale: string | null
): Promise<void> {
  await owner.tenant.update({ where: { id: tenantId }, data: { codiceFiscale } })
}

export const XML_REGISTRO =
  '<?xml version="1.0"?><reg:Registrazioni xmlns:reg="urn:test">dati</reg:Registrazioni>'

export interface OpzioniEsportazione {
  anno?: number
  da?: number
  a?: number
  stato?: string
  dataCreazione?: Date
  xml?: string
  /** Impronta scritta nella riga (default: quella dell'XML). */
  sha256File?: string
  precedenteId?: string | null
  transazione?: string | null
}

export async function creaEsportazione(
  owner: PrismaClient,
  s: ScenarioEsportazioni,
  o: OpzioniEsportazione = {}
): Promise<string> {
  const xml = o.xml ?? XML_REGISTRO
  const anno = o.anno ?? 2026
  // La catena e` lineare (unici parziali sulla «prima» e sul predecessore): per default si accoda all'ultima.
  const [ultima] = await owner.$queryRawUnsafe<{ id: string; anno: number; a: number }[]>(
    `SELECT id::text, anno::int, progressivo_a AS a FROM esportazioni_registro_rentri
      WHERE registro_id = $1::uuid ORDER BY created_at DESC, id DESC LIMIT 1`,
    s.registroId
  )
  const da = o.da ?? (ultima && ultima.anno === anno ? ultima.a + 1 : 1)
  const a = o.a ?? da + 2
  const precedente = o.precedenteId === undefined ? (ultima?.id ?? null) : o.precedenteId
  const stato = o.stato ?? 'VALIDATA'
  const validata = stato === 'VALIDATA' || stato === 'VALIDATA_CON_AVVISI'
  const r = await owner.esportazioneRegistroRentri.create({
    data: {
      tenantId: s.tenantId,
      registroId: s.registroId,
      anno,
      progressivoDa: da,
      progressivoA: a,
      numeroRegistrazioni: a - da + 1,
      dataCreazione: o.dataCreazione ?? new Date('2026-03-31T10:00:00Z'),
      precedenteId: precedente,
      digestValue: Buffer.alloc(32, 7).toString('base64'),
      sha256File: o.sha256File ?? sha(Buffer.from(xml, 'utf8')),
      xml: gzipSync(Buffer.from(xml, 'utf8')),
      firmato: true,
      certificatoSha256: sha('certificato'),
      creataDa: randomUUID(),
    },
  })
  if (stato !== 'GENERATA') {
    await owner.esportazioneRegistroRentri.update({
      where: { id: r.id },
      data: {
        stato: stato as 'VALIDATA',
        transazioneValidazioneId: validata
          ? o.transazione === undefined
            ? randomUUID()
            : o.transazione
          : null,
      },
    })
  }
  return r.id
}

/** Azienda con un registro, le sue annotazioni 1..n dell'anno e la configurazione. */
export async function creaAziendaRegistro(
  owner: PrismaClient,
  o: { annotazioni?: number; anno?: number; config?: OpzioniConfigurazione } = {}
): Promise<ScenarioEsportazioni> {
  const s = await scenarioEsportazioni(owner)
  await aggiungiAnnotazioni(owner, s, o.anno ?? 2026, 1, o.annotazioni ?? 6)
  await impostaCodiceFiscale(owner, s.tenantId, 'RSSMRA80A01H501U')
  if (o.config !== null) await creaConfigurazione(owner, s.tenantId, o.config)
  return s
}

export interface OpzioniFir {
  stato?: string | null
  produttorePiva?: string
  trasportatorePiva?: string
  destinatarioPiva?: string
}

/** Crea un FIR (con il repository applicativo) e lo porta nello stato indicato presso l'ente. */
export async function creaFir(
  owner: PrismaClient,
  tenantId: string,
  userId: string,
  o: OpzioniFir = {}
): Promise<{ firId: string; numero: string }> {
  const REG = '11111111-1111-4111-8111-111111111111'
  const fir = FIR.create({
    produttoreId: REG,
    rifiuto: { cerCode: '150101', quantita: 100 },
    trasportatoreId: REG,
    destinatarioId: REG,
    tenantId,
    creatoDaUserId: userId,
  } as never)
  await new FIRPrismaRepository(owner as never, owner as never).save(fir)
  const numero = `FIR ${randomUUID().slice(0, 8).toUpperCase()}`
  await owner.$executeRawUnsafe(
    `UPDATE firs SET rentri_numero_fir = $2,
        rentri_stato_formulario = $3::rentri_stato_formulario,
        producer_partita_iva = $4,
        carrier_partita_iva = $5,
        receiver_partita_iva = $6
     WHERE id = $1::uuid`,
    fir.id,
    numero,
    o.stato === undefined ? 'Accettato' : o.stato,
    o.produttorePiva ?? '11111111111',
    o.trasportatorePiva ?? '22222222222',
    o.destinatarioPiva ?? '33333333333'
  )
  return { firId: fir.id, numero }
}

export async function creaXfir(
  owner: PrismaClient,
  tenantId: string,
  firId: string,
  o: { testo?: string; origine?: string; stato?: string; creatoIl?: Date; scaricatoIl?: Date } = {}
): Promise<{ id: string; sha256: string; contenuto: Buffer }> {
  const contenuto = Buffer.from(`PK-xfir-${o.testo ?? randomUUID()}`, 'utf8')
  const sha256 = sha(contenuto)
  const [r] = await owner.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO fir_xfir_rentri
       (tenant_id, fir_id, numero_fir, contenuto, sha256, dimensione, nome_file, stato_formulario, origine,
        scaricato_il, created_at)
     VALUES ($1::uuid, $2::uuid, 'NUM-XFIR', $3, $4, $5::int, 'fir.zip', $6, $7,
        COALESCE($8::timestamptz, now()), COALESCE($9::timestamptz, now()))
     RETURNING id::text AS id`,
    tenantId,
    firId,
    contenuto,
    sha256,
    contenuto.length,
    o.stato ?? 'Accettato',
    o.origine ?? 'AUTOMATICO',
    o.scaricatoIl ?? null,
    o.creatoIl ?? null
  )
  return { id: r.id, sha256, contenuto }
}

export interface FatturaDiProva {
  documentoId: string
  xml: Buffer
}

export interface OpzioniFattura {
  stato?: 'BOZZA' | 'DEFINITIVO' | 'ANNULLATO'
  /** `false` = DEFINITIVO ma mai emesso (nessun XML confermato). */
  emessa?: boolean
  dataDocumento?: string
  /** Da quante ore e` stata emessa (`emesso_il`); default 48, fuori dalla finestra dei 24 h. */
  emessaOreFa?: number
  /** `FPR12` (default) o `FPA12`. */
  formato?: string
  cessionarioPiva?: string | null
  /** Trasmissioni SDI da creare, dalla piu' vecchia alla piu' recente. */
  trasmissioni?: {
    stato: string
    idSdi?: string | null
    notifiche?: { tipo: string; testo: string }[]
  }[]
}

export async function creaFattura(
  owner: PrismaClient,
  tenantId: string,
  registroIvaId: string,
  o: OpzioniFattura = {}
): Promise<FatturaDiProva> {
  const stato = o.stato ?? 'DEFINITIVO'
  const data = o.dataDocumento ?? '2026-03-15'
  const { documentoId } = await creaDocumentoDiTest(owner, tenantId, {
    stato: stato === 'ANNULLATO' ? 'ANNULLATO' : 'BOZZA',
    registroIvaId,
    anno: Number(data.slice(0, 4)),
    dataDocumento: data,
  })
  const xml = Buffer.from(`<FatturaElettronica>${randomUUID()}</FatturaElettronica>`, 'utf8')
  if (stato === 'ANNULLATO') return { documentoId, xml }
  const foto = {
    cedente: { denominazione: 'Cedente SRL', partitaIva: '01234567897', codiceFiscale: null },
    cessionario: {
      denominazione: 'Cliente SRL',
      partitaIva: o.cessionarioPiva === undefined ? '09876543210' : o.cessionarioPiva,
      codiceFiscale: 'RSSMRA80A01H501U',
    },
  }
  await owner.$executeRawUnsafe(
    `UPDATE documenti_fattura SET fotografia = $2::jsonb, formato_trasmissione = $3, updated_at = now() WHERE id = $1::uuid`,
    documentoId,
    JSON.stringify(foto),
    o.formato ?? 'FPR12'
  )
  if (stato === 'BOZZA') return { documentoId, xml }
  const [mx] = await owner.$queryRawUnsafe<{ n: number }[]>(
    `SELECT COALESCE(max(numero), 0)::int + 1 AS n FROM documenti_fattura WHERE tenant_id = $1::uuid`,
    tenantId
  )
  await owner.$executeRawUnsafe(
    `UPDATE documenti_fattura
        SET stato = 'DEFINITIVO', numero = $2::int, numero_testo = $3, definito_il = now(), updated_at = now()
      WHERE id = $1::uuid`,
    documentoId,
    mx.n,
    String(mx.n)
  )
  if (o.emessa !== false) {
    await owner.$executeRawUnsafe(
      `UPDATE documenti_fattura
          SET xml = $2, xml_sha256 = $3, xml_generato_il = now(), emesso_il = now() - make_interval(hours => $5::int),
              progressivo_file = $4, updated_at = now()
        WHERE id = $1::uuid`,
      documentoId,
      xml,
      sha(xml),
      String(mx.n).padStart(5, '0'),
      o.emessaOreFa ?? 48
    )
  }
  for (const t of o.trasmissioni ?? []) {
    const [tr] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO trasmissioni_sdi
         (tenant_id, documento_id, provider, ambiente, nome_file, xml_sha256, stato, id_provider, id_sdi, updated_at)
       VALUES ($1::uuid, $2::uuid, 'fake', 'SANDBOX', $3, $4, $5::stato_trasmissione_sdi, 'prov-1', $6, now())
       RETURNING id::text AS id`,
      tenantId,
      documentoId,
      `IT01234567897_${String(mx.n).padStart(5, '0')}.xml`,
      sha(xml),
      t.stato,
      t.idSdi === undefined ? '123456' : t.idSdi
    )
    let secondi = 0
    for (const n of t.notifiche ?? []) {
      const file = Buffer.from(n.testo, 'utf8')
      secondi++
      await owner.$executeRawUnsafe(
        `INSERT INTO notifiche_sdi
           (tenant_id, trasmissione_id, tipo, fonte, chiave_dedup, file, file_sha256, ricevuta_il)
         VALUES ($1::uuid, $2::uuid, $3, 'WEBHOOK', $4, $5, $6, now() + ($7::int * interval '1 second'))`,
        tenantId,
        tr.id,
        n.tipo,
        `${n.tipo}-${randomUUID()}`,
        file,
        sha(file),
        secondi
      )
    }
  }
  return { documentoId, xml }
}

export { creaScenarioFatturazione, partitaIvaUnica }
