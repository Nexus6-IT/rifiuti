/** Fixture Postgres della pianificazione dei giri. Scrive col client PROPRIETARIO, `tenantId` esplicito. */
import { randomUUID } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import {
  creaDittaConRuolo,
  partitaIvaUnica,
  type DatiDittaDiTest,
  type RisultatoDittaConRuolo,
} from './anagrafiche-di-test'

/** Domenica. */
export const DATA_GIRO = '2026-12-20'

export interface AziendaGiri {
  t: string
  utente: string
  /** Trasportatore con la partita IVA dell'azienda. */
  principale: RisultatoDittaConRuolo
  produttore: RisultatoDittaConRuolo
  destinatario: RisultatoDittaConRuolo
}

export const giorno = (data: string): Date => new Date(`${data}T00:00:00.000Z`)

/** Mette il punto a mano sulla sede (CHECK: coordinate e origine insieme). */
export const mettiPunto = (owner: PrismaClient, sedeId: string, lat: number, lon: number) =>
  owner.sedeDitta.update({
    where: { id: sedeId },
    data: { latitudine: lat, longitudine: lon, coordinateOrigine: 'MANUALE' },
  })

export async function creaAziendaGiri(
  owner: PrismaClient,
  produttore: DatiDittaDiTest = {}
): Promise<AziendaGiri> {
  const partitaIva = partitaIvaUnica()
  const t = (
    await owner.tenant.create({
      data: { partitaIva, ragioneSociale: 'Giri SRL', country: 'IT' },
    })
  ).id
  const sigla = partitaIvaUnica()
  const utente = (
    await owner.user.create({
      data: {
        tenantId: t,
        keycloakId: `kc-giri-${sigla}`,
        fiscalCode: `GIR${sigla}`,
        firstName: 'Prova',
        lastName: 'Giri',
        email: `giri-${sigla}@example.test`,
        role: 'ADMIN',
      },
    })
  ).id
  const azienda = {
    t,
    utente,
    principale: await creaDittaConRuolo(owner, t, 'TRASPORTATORE', {
      ragioneSociale: 'Giri SRL',
      partitaIva,
    }),
    produttore: await creaDittaConRuolo(owner, t, 'PRODUTTORE', {
      ragioneSociale: 'Officina Alfa',
      ...produttore,
    }),
    destinatario: await creaDittaConRuolo(owner, t, 'DESTINATARIO'),
  }
  await mettiPunto(owner, azienda.principale.sedeId, 41.9, 12.5)
  await mettiPunto(owner, azienda.produttore.sedeId, 41.95, 12.55)
  return azienda
}

export const creaMezzo = async (
  owner: PrismaClient,
  a: AziendaGiri,
  dati: Partial<Prisma.AutomezzoUncheckedCreateInput> = {}
): Promise<string> =>
  (
    await owner.automezzo.create({
      data: {
        tenantId: a.t,
        targa: `GP${randomUUID().slice(0, 6).toUpperCase()}`,
        portataKg: 1000,
        creatoDa: a.utente,
        ...dati,
      },
    })
  ).id

export const creaAutista = async (
  owner: PrismaClient,
  a: AziendaGiri,
  cognome: string,
  dati: Partial<Prisma.AutistaUncheckedCreateInput> = {}
): Promise<string> =>
  (
    await owner.autista.create({
      data: { tenantId: a.t, nome: 'Prova', cognome, creatoDa: a.utente, ...dati },
    })
  ).id

export const creaRitiro = async (
  owner: PrismaClient,
  a: AziendaGiri,
  dati: Partial<Prisma.RitiroUncheckedCreateInput> = {}
): Promise<string> =>
  (
    await owner.ritiro.create({
      data: {
        tenantId: a.t,
        creatoDa: a.utente,
        dataPrevista: giorno(DATA_GIRO),
        produttoreId: a.produttore.ruoloId,
        produttoreSedeId: a.produttore.sedeId,
        trasportatoreId: a.principale.ruoloId,
        destinatarioId: a.destinatario.ruoloId,
        destinatarioSedeId: a.destinatario.sedeId,
        cerCode: '15 01 01',
        descrizione: 'Imballaggi',
        quantitaPresunta: 100,
        tipoOperazione: 'RECOVERY',
        codiceOperazione: 'R13',
        ...dati,
      },
      select: { id: true },
    })
  ).id

export const creaFirDelRitiro = async (
  owner: PrismaClient,
  a: AziendaGiri,
  ritiroId: string,
  status: 'DRAFT' | 'CANCELLED' = 'DRAFT'
): Promise<string> => {
  const piva = partitaIvaUnica()
  return (
    await owner.fIR.create({
      data: {
        tenantId: a.t,
        producerUserId: a.utente,
        ritiroId,
        producerPartitaIva: piva,
        producerName: 'Produttore',
        producerAddress: 'Via Prova 1',
        carrierPartitaIva: piva,
        carrierName: 'Trasportatore',
        carrierVehiclePlate: 'AB123CD',
        receiverPartitaIva: piva,
        receiverName: 'Destinatario',
        receiverAddress: 'Via Destinazione 1',
        cerCode: '15 01 01',
        wasteDescription: 'Imballaggi',
        wasteCategory: 'Non pericoloso',
        quantity: 100,
        unit: 'KG',
        status,
        transportDate: giorno(DATA_GIRO),
      },
      select: { id: true },
    })
  ).id
}
