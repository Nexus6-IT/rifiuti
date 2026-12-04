/**
 * Solo per i test (import I9, sblocco dell'invio): prepara, col client del PROPRIETARIO, un'azienda con
 * un registro collegato a RENTRI, un lotto `COMPLETATO` e un rapporto `CHIUSO` con il verbale firmato,
 * cioe' tutto cio' che lo sblocco pretende. I movimenti e i FIR importati si aggiungono dopo, con
 * `creaMovimentoImportato` e `creaFirImportato`.
 */
import type { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'crypto'
import { partitaIvaUnica } from '../anagrafiche-di-test'
import { creaMovimentoImportato } from './movimento-importato'

let n = 0
let nArchivio = 0
let nProgressivo = 0

export const MOTIVO_FIR_BLOCCATO = 'Importato: invio a RENTRI bloccato fino alla riconciliazione'

export interface AziendaSblocco {
  tenantId: string
  utenteId: string
  unitaLocaleId: string
  registroId: string
}

export async function aziendaPerSblocco(
  owner: PrismaClient,
  opzioni: {
    registroCollegato?: boolean
    ruolo?: 'ADMIN' | 'SUPER_ADMIN'
    /** Inizio dell'obbligo dell'azienda (`YYYY-MM-DD`); `null` = non impostato. Default 2025-02-13. */
    obbligoDal?: string | null
  } = {}
): Promise<AziendaSblocco> {
  const t = await owner.tenant.create({
    data: {
      partitaIva: partitaIvaUnica(),
      ragioneSociale: 'Sblocco import SRL',
      country: 'IT',
      subscriptionTier: 'ENTERPRISE',
      obbligoRegistroRentriDal:
        opzioni.obbligoDal === null
          ? null
          : new Date(`${opzioni.obbligoDal ?? '2025-02-13'}T00:00:00Z`),
    },
  })
  const u = await owner.user.create({
    data: {
      tenantId: t.id,
      keycloakId: `kc-sblocco-${t.id}`,
      fiscalCode: `SBLO${++n}${Date.now()}`.slice(0, 16),
      firstName: 'Prova',
      lastName: 'Sblocco',
      email: `sblocco-${t.id}@example.test`,
      role: opzioni.ruolo ?? 'ADMIN',
    },
  })
  const sede = await owner.rentriUnitaLocale.create({
    data: {
      tenantId: t.id,
      numIscrSito: `OP0001SB${String(++n).padStart(6, '0')}-MI0001`,
      denominazione: 'Sede',
      principale: true,
    },
  })
  const registro = await owner.registroRifiuti.create({
    data: {
      tenantId: t.id,
      unitaLocaleId: sede.id,
      descrizione: 'Registro sblocco',
      ...(opzioni.registroCollegato === false ? {} : { identificativoRentri: 'RABCDE12345' }),
    },
  })
  return { tenantId: t.id, utenteId: u.id, unitaLocaleId: sede.id, registroId: registro.id }
}

/** Lotto di prova gia' concluso (`COMPLETATO`), pronto per rapporto e sblocco. */
export async function lottoConcluso(
  owner: PrismaClient,
  tenantId: string,
  ambito: 'REGISTRO' | 'FIR' | 'GIACENZE' | 'ANAGRAFICHE' = 'REGISTRO'
): Promise<string> {
  const lotto = await owner.lottoImport.create({
    data: {
      tenantId,
      importSource: 'LEGACY',
      archivio: `WW${String(++nArchivio).padStart(4, '0')}2026`,
      ambito,
      formatoStaging: 'legacy-staging/1',
      hashStaging: 'a'.repeat(64),
    },
  })
  return lotto.id
}

/** Porta il lotto a `COMPLETATO` (dopo aver inserito le righe: un lotto concluso non si modifica piu'). */
export async function concludiLotto(owner: PrismaClient, lottoId: string): Promise<void> {
  await owner.lottoImport.update({
    where: { id: lottoId },
    data: { stato: 'COMPLETATO', conclusoIl: new Date() },
  })
}

export interface RapportoChiusoDiProva {
  radiceId: string
  versione: number
  verbaleSha256: string
}

/**
 * Rapporto (versione 1, o `versione` con le precedenti) CHIUSO sui lotti indicati, con o senza
 * verbale. Scritto dal proprietario: non e' un rapporto calcolato, e' lo stato che lo sblocco legge.
 */
export async function rapportoChiusoDiProva(
  owner: PrismaClient,
  az: Pick<AziendaSblocco, 'tenantId' | 'utenteId'>,
  lottiIds: string[],
  opzioni: { verbale?: boolean; chiuso?: boolean } = {}
): Promise<RapportoChiusoDiProva> {
  const id = randomUUID()
  const chiuso = opzioni.chiuso ?? true
  const h = (t: string) => createHash('sha256').update(t).digest('hex')
  await owner.rapportoRiconciliazione.create({
    data: {
      id,
      tenantId: az.tenantId,
      radiceId: id,
      versione: 1,
      lottiImportIds: lottiIds,
      esiti: {
        formato: 'wasteflow-riconciliazione/1',
        archivioSorgente: 'WW00012026',
        hashRapportoSorgente: h('sorgente'),
        confronti: [],
        campione: {},
        accettazioni: {},
      },
      hashRapporto: h(`rapporto-${id}`),
      hashSorgente: h('sorgente'),
      stato: chiuso ? 'CHIUSO' : 'APERTO',
      chiusoDa: chiuso ? az.utenteId : null,
      chiusoIl: chiuso ? new Date() : null,
    },
  })
  const contenuto = Buffer.from(`%PDF-1.4 verbale firmato ${id}`)
  const sha = createHash('sha256').update(contenuto).digest('hex')
  if (opzioni.verbale ?? true) {
    await owner.verbaleRiconciliazione.create({
      data: {
        tenantId: az.tenantId,
        rapportoRadiceId: id,
        versioneRapporto: 1,
        nomeFile: 'verbale.pdf',
        mime: 'application/pdf',
        dimensione: contenuto.length,
        sha256: sha,
        contenuto,
        caricatoDa: az.utenteId,
      },
    })
  }
  return { radiceId: id, versione: 1, verbaleSha256: sha }
}

/**
 * Movimento importato (con la riga `DA_RICONCILIARE`) di data e identificativo RENTRI a scelta.
 * `identificativo` valorizza `identificativo_rentri` come farebbe la lettura della sorgente.
 */
export async function movimentoPerSblocco(
  owner: PrismaClient,
  az: Pick<AziendaSblocco, 'tenantId' | 'registroId'>,
  lottoId: string,
  opzioni: { data?: string; identificativo?: string } = {}
): Promise<{ movimentoId: string; progressivo: number }> {
  const data = new Date(opzioni.data ?? '2026-03-01T10:00:00Z')
  const progressivo = 700_000 + ++nProgressivo
  const { movimentoId } = await creaMovimentoImportato(
    owner,
    { tenantId: az.tenantId, registroId: az.registroId, lottoId },
    { movementDate: data, registrationDate: data, progressiveNumber: progressivo }
  )
  if (opzioni.identificativo) {
    await owner.movimentoTrasmissioneRentri.update({
      where: { movimentoId },
      data: { identificativoRentri: opzioni.identificativo },
    })
  }
  return { movimentoId, progressivo }
}

/** FIR importato, nato bloccato come pretende il database. */
export async function creaFirImportato(
  owner: PrismaClient,
  az: Pick<AziendaSblocco, 'tenantId' | 'utenteId'>,
  lottoId: string | null
): Promise<string> {
  n++
  const f = await owner.fIR.create({
    data: {
      tenantId: az.tenantId,
      producerUserId: az.utenteId,
      producerPartitaIva: '00000000000',
      producerName: 'Produttore',
      producerAddress: 'Via Roma 1',
      carrierPartitaIva: '00000000001',
      carrierName: 'Trasportatore',
      carrierVehiclePlate: 'AB123CD',
      receiverPartitaIva: '00000000002',
      receiverName: 'Destinatario',
      receiverAddress: 'Via Roma 2',
      cerCode: '15 01 01',
      wasteDescription: 'Imballaggi',
      wasteCategory: 'Non pericoloso',
      quantity: 5,
      transportDate: new Date('2026-03-05T08:00:00Z'),
      provenienza: 'SPECIALE',
      firNumber: `FIR/SBL/${Date.now()}/${n}`,
      ...(lottoId
        ? {
            importSource: 'LEGACY',
            legacyKey: `0001|2026|FORMULARI|sbl-${n}-${Date.now()}`,
            lottoImportId: lottoId,
            bloccatoInvio: true,
            motivoBloccoInvio: MOTIVO_FIR_BLOCCATO,
          }
        : {}),
    } as never,
  })
  return f.id
}
