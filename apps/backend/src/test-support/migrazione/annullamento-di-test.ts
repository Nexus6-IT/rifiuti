/**
 * Solo per i test (import I10, annullamento del lotto): prepara, col client del PROPRIETARIO, un'azienda
 * con un lotto `COMPLETATO` che contiene un po' di tutto cio' che un lotto puo' avere (anagrafiche con le
 * loro dipendenze interne, una giacenza, movimenti con la riga `DA_RICONCILIARE`, un FIR), e le funzioni
 * che aggiungono le dipendenze che l'annullamento deve rifiutare. Dati sintetici.
 */
import type { PrismaClient } from '@prisma/client'
import { randomUUID } from 'crypto'
import { partitaIvaUnica } from '../anagrafiche-di-test'
import {
  aziendaPerSblocco,
  AziendaSblocco,
  concludiLotto,
  creaFirImportato,
  lottoConcluso,
  movimentoPerSblocco,
} from './sblocco-di-test'

let n = 0

export interface LottoCompleto {
  az: AziendaSblocco
  lotto: string
  ditta: string
  sede: string
  produttore: string
  trasportatore: string
  destinatario: string
  automezzo: string
  giacenza: string
  movimenti: string[]
  fir: string
}

/** Ditta + sede principale, importate nel lotto (chiave legacy distinta per riga). */
export async function dittaImportata(
  owner: PrismaClient,
  tenantId: string,
  lotto: string | null
): Promise<{ dittaId: string; sedeId: string }> {
  n++
  const prov = (tabella: string) =>
    lotto
      ? {
          importSource: 'LEGACY',
          legacyKey: `0001|2026|${tabella}|${randomUUID().slice(0, 8)}-${n}`,
          lottoImportId: lotto,
        }
      : {}
  const d = await owner.ditta.create({
    data: {
      tenantId,
      ragioneSociale: `Ditta annullamento ${n}`,
      partitaIva: partitaIvaUnica(),
      ...prov('DITTE'),
    } as never,
  })
  const s = await owner.sedeDitta.create({
    data: {
      tenantId,
      dittaId: d.id,
      via: 'Via Roma',
      civico: '1',
      cap: '00100',
      comune: 'Roma',
      provincia: 'RM',
      principale: true,
      ...prov('SEDI'),
    } as never,
  })
  return { dittaId: d.id, sedeId: s.id }
}

/** Un lotto `COMPLETATO` con righe in tutte le tabelle con provenienza. */
export async function lottoCompleto(
  owner: PrismaClient,
  opzioni: { ruolo?: 'ADMIN' | 'SUPER_ADMIN' } = {}
): Promise<LottoCompleto> {
  const az = await aziendaPerSblocco(owner, { ruolo: opzioni.ruolo ?? 'SUPER_ADMIN' })
  const lotto = await lottoConcluso(owner, az.tenantId)
  const prov = (tabella: string) => ({
    importSource: 'LEGACY',
    legacyKey: `0001|2026|${tabella}|${randomUUID().slice(0, 8)}`,
    lottoImportId: lotto,
  })
  n++
  const base = await dittaImportata(owner, az.tenantId, lotto)
  const produttore = await owner.produttore.create({
    data: { tenantId: az.tenantId, ...base, ...prov('PRODUTTORI') } as never,
  })
  const altra = await dittaImportata(owner, az.tenantId, lotto)
  const trasportatore = await owner.trasportatore.create({
    data: {
      tenantId: az.tenantId,
      ...altra,
      numeroIscrizione: `ALBO-ANN-${n}`,
      ...prov('TRASPORTATORI'),
    } as never,
  })
  const terza = await dittaImportata(owner, az.tenantId, lotto)
  const destinatario = await owner.destinatario.create({
    data: {
      tenantId: az.tenantId,
      ...terza,
      numeroAutorizzazione: `AUT-ANN-${n}`,
      ...prov('DESTINATARI'),
    } as never,
  })
  const automezzo = await owner.automezzo.create({
    data: {
      tenantId: az.tenantId,
      targa: `AN${Date.now() % 100000}${n}`.slice(0, 15),
      creatoDa: az.utenteId,
      trasportatoreId: trasportatore.id,
      ...prov('AUTOMEZZI'),
    } as never,
  })
  const giacenza = await owner.giacenzaIniziale.create({
    data: {
      tenantId: az.tenantId,
      registroId: az.registroId,
      cerCode: '20 03 01',
      quantita: 10,
      unita: 'KG',
      dataRiferimento: new Date('2025-12-31T00:00:00.000Z'),
      impostatoDa: az.utenteId,
      provenienza: 'IMPORTAZIONE',
      ...prov('GIACENZE'),
    } as never,
  })
  const m1 = await movimentoPerSblocco(owner, az, lotto)
  const m2 = await movimentoPerSblocco(owner, az, lotto)
  const fir = await creaFirImportato(owner, az, lotto)
  await concludiLotto(owner, lotto)
  return {
    az,
    lotto,
    ditta: base.dittaId,
    sede: base.sedeId,
    produttore: produttore.id,
    trasportatore: trasportatore.id,
    destinatario: destinatario.id,
    automezzo: automezzo.id,
    giacenza: giacenza.id,
    movimenti: [m1.movimentoId, m2.movimentoId],
    fir,
  }
}

/** Quante righe di ciascuna tabella con provenienza restano per il lotto. */
export async function righeDelLotto(
  owner: PrismaClient,
  lotto: string
): Promise<Record<string, number>> {
  const tabelle = [
    'ditte',
    'sedi_ditte',
    'produttori',
    'trasportatori',
    'destinatari',
    'automezzi',
    'giacenze_iniziali',
    'waste_movements',
    'firs',
  ]
  const out: Record<string, number> = {}
  for (const t of tabelle) {
    const [r] = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
      `SELECT count(*) AS c FROM ${t} WHERE lotto_import_id = '${lotto}'::uuid`
    )
    out[t] = Number(r.c)
  }
  const [t] = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM movimenti_trasmissione_rentri x
       JOIN waste_movements m ON m.id = x.movimento_id WHERE m.lotto_import_id = '${lotto}'::uuid`
  )
  out.movimenti_trasmissione_rentri = Number(t.c)
  return out
}

/** Movimento non importato (ordinario) nel registro dell'azienda. */
export async function movimentoOrdinario(
  owner: PrismaClient,
  az: Pick<AziendaSblocco, 'tenantId' | 'registroId'>,
  extra: Record<string, unknown> = {}
): Promise<string> {
  n++
  const m = await owner.wasteMovement.create({
    data: {
      tenantId: az.tenantId,
      registroId: az.registroId,
      progressiveYear: 2026,
      progressiveNumber: 800_000 + n + (Date.now() % 100_000),
      type: 'CARICO',
      movementDate: new Date('2026-04-01T10:00:00Z'),
      registrationDate: new Date('2026-04-01T10:00:00Z'),
      causale: 'PRODUZIONE_INTERNA',
      cerCode: '15 01 01',
      wastePhysicalState: 'Solido',
      quantity: 3,
      unit: 'KG',
      ...extra,
    } as never,
  })
  return m.id
}
