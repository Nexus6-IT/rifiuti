/**
 * Dati di partenza della pianificazione di un giorno: ritiri, mezzi, autisti, zone e depositi
 * dell'azienda. Va chiamato dentro una transazione nel contesto dell'azienda.
 */
import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import {
  eRitiroAdr,
  quantitaInKg,
  type AutistaPianificabile,
  type BloccoRitiro,
  type InputPianificazione,
  type MezzoPianificabile,
  type Punto,
  type RitiroPianificabile,
} from '../../../domain/giri'
import { origineEffettiva } from '../../../domain/ritiri'
import { normalizzaComune } from '../coordinate/comune-normalizzato'
import { trasportatoriDellAzienda, type TrasportatoreAzienda } from '../zone/trasportatori-azienda'
import { mascheraInGiorni } from '../zone/zone.input'
import {
  VERSIONE_CON_FIR,
  type AvvisoGenerale,
  type DepositoGiroVista,
  type RichiestaProposta,
  type RitiroInAnteprima,
  type RitiroTerzoVista,
} from './pianificazione.tipi'
import { codiceAttuale } from '../../reference-data/comune-attuale'

type Tx = Prisma.TransactionClient

export interface DatiPianificazione {
  input: InputPianificazione
  /** Dati da mostrare dei ritiri di `input`, per id. */
  ritiri: Map<string, RitiroInAnteprima>
  ritiriTerzi: RitiroTerzoVista[]
  depositi: DepositoGiroVista[]
  avvisiGenerali: AvvisoGenerale[]
}

/** Come letto dal database: `trasportatoreId` null = del trasportatore principale. */
type SenzaPrincipale<T> = Omit<T, 'trasportatoreId'> & { trasportatoreId: string | null }

interface Zona {
  id: string
  giorni: number[]
}

const SELECT_RITIRO = {
  id: true,
  versione: true,
  createdAt: true,
  trasportatoreId: true,
  automezzoId: true,
  autistaId: true,
  ordineGiro: true,
  pianificazioneOrigine: true,
  cerCode: true,
  descrizione: true,
  quantitaPresunta: true,
  unita: true,
  fascia: true,
  produttore: { select: { ditta: { select: { ragioneSociale: true } } } },
  trasportatore: { select: { ditta: { select: { ragioneSociale: true } } } },
  produttoreSede: {
    select: {
      id: true,
      denominazione: true,
      via: true,
      civico: true,
      comune: true,
      provincia: true,
      latitudine: true,
      longitudine: true,
    },
  },
  firs: { where: { status: { not: 'CANCELLED' } }, select: { id: true }, take: 1 },
} satisfies Prisma.RitiroSelect

type RigaRitiro = Prisma.RitiroGetPayload<{ select: typeof SELECT_RITIRO }>

const inizioGiorno = (data: string): Date => new Date(`${data}T00:00:00.000Z`)

/** 1 = lunedì … 7 = domenica, dalla sola data: l'ora locale del server non conta. */
const giornoIso = (data: string): number => inizioGiorno(data).getUTCDay() || 7

const punto = (s: {
  latitudine: Prisma.Decimal | null
  longitudine: Prisma.Decimal | null
}): Punto | null =>
  s.latitudine && s.longitudine
    ? { lat: s.latitudine.toNumber(), lon: s.longitudine.toNumber() }
    : null

const chiaveComune = (comune: string, provincia: string): string =>
  `${provincia.trim().toUpperCase()}|${normalizzaComune(comune)}`

@Injectable()
export class CaricaInputRepository {
  async carica(tx: Tx, tenantId: string, scelte: RichiestaProposta): Promise<DatiPianificazione> {
    const trasportatori = await trasportatoriDellAzienda(tx, tenantId)
    const suoi = new Set(trasportatori.map(t => t.id))
    // Mezzi e autisti senza trasportatore sono del principale; se l'azienda non ne ha uno restano fuori,
    // con un avviso.
    const principale = trasportatori.find(t => t.principale)?.id ?? null
    const conTrasportatore = <T extends { trasportatoreId: string | null }>(elenco: T[]) =>
      elenco.flatMap(x => {
        const trasportatoreId = x.trasportatoreId ?? principale
        return trasportatoreId && suoi.has(trasportatoreId) ? [{ ...x, trasportatoreId }] : []
      })

    const zone = await this.zonePerComune(tx, tenantId)
    const depositi = await this.depositi(tx, tenantId, trasportatori)
    const mezzi = await this.mezzi(tx, tenantId)
    const autisti = await this.autisti(tx, tenantId, scelte)
    const anagrafica = [...mezzi, ...autisti]

    const righe = await tx.ritiro.findMany({
      where: { tenantId, stato: 'PROGRAMMATO', dataPrevista: inizioGiorno(scelte.data) },
      orderBy: { id: 'asc' },
      select: SELECT_RITIRO,
    })
    const pianificabili = righe.filter(r => suoi.has(r.trasportatoreId))
    const sbloccati = new Set(scelte.sbloccati)
    const oggi = giornoIso(scelte.data)

    return {
      input: {
        trasportatori: depositi.map(d => ({
          id: d.trasportatoreId,
          deposito:
            d.latitudine !== null && d.longitudine !== null
              ? { lat: d.latitudine, lon: d.longitudine }
              : null,
        })),
        mezzi: conTrasportatore(mezzi),
        autisti: conTrasportatore(autisti),
        ritiri: pianificabili.map(r => pianificabile(r, sbloccati, zone, oggi)),
      },
      ritiri: new Map(pianificabili.map(r => [r.id, inAnteprima(r, sbloccati)])),
      ritiriTerzi: righe
        .filter(r => !suoi.has(r.trasportatoreId))
        .map(r => ({
          ritiroId: r.id,
          trasportatore: r.trasportatore.ditta.ragioneSociale,
          produttore: r.produttore.ditta.ragioneSociale,
          comune: r.produttoreSede.comune,
        })),
      depositi,
      avvisiGenerali:
        !principale && (anagrafica.length === 0 || anagrafica.some(x => x.trasportatoreId === null))
          ? ['TRASPORTATORE_PRINCIPALE_ASSENTE']
          : [],
    }
  }

  private async mezzi(
    tx: Tx,
    tenantId: string
  ): Promise<Array<SenzaPrincipale<MezzoPianificabile>>> {
    const righe = await tx.automezzo.findMany({
      where: { tenantId, attivo: true },
      orderBy: [{ targa: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        targa: true,
        trasportatoreId: true,
        portataKg: true,
        adr: true,
        zoneGiro: { select: { zonaId: true }, orderBy: { zonaId: 'asc' } },
      },
    })
    return righe.map(m => ({
      id: m.id,
      targa: m.targa,
      trasportatoreId: m.trasportatoreId,
      portataKg: m.portataKg?.toNumber() ?? null,
      adr: m.adr,
      zonePreferite: m.zoneGiro.map(z => z.zonaId),
    }))
  }

  private async autisti(
    tx: Tx,
    tenantId: string,
    { data, autistiEsclusi }: RichiestaProposta
  ): Promise<Array<SenzaPrincipale<AutistaPianificabile>>> {
    const giorno = inizioGiorno(data)
    const righe = await tx.autista.findMany({
      where: {
        tenantId,
        attivo: true,
        id: { notIn: autistiEsclusi ?? [] },
        OR: [{ patenteScadenza: null }, { patenteScadenza: { gte: giorno } }],
      },
      orderBy: [{ cognome: 'asc' }, { nome: 'asc' }, { id: 'asc' }],
      select: { id: true, nome: true, cognome: true, trasportatoreId: true, adrScadenza: true },
    })
    return righe.map(a => ({
      id: a.id,
      etichetta: `${a.cognome} ${a.nome}`,
      trasportatoreId: a.trasportatoreId,
      adrValido: a.adrScadenza !== null && a.adrScadenza > giorno,
    }))
  }

  private async depositi(
    tx: Tx,
    tenantId: string,
    trasportatori: TrasportatoreAzienda[]
  ): Promise<DepositoGiroVista[]> {
    const sedi = await tx.sedeDitta.findMany({
      where: { tenantId, id: { in: trasportatori.map(t => t.depositoSedeId) } },
      select: {
        id: true,
        via: true,
        civico: true,
        comune: true,
        latitudine: true,
        longitudine: true,
        ditta: { select: { ragioneSociale: true } },
      },
    })
    const perId = new Map(sedi.map(s => [s.id, s]))
    return trasportatori.flatMap(t => {
      const s = perId.get(t.depositoSedeId)
      if (!s) return []
      return {
        trasportatoreId: t.id,
        etichetta: `${s.ditta.ragioneSociale} - ${s.via} ${s.civico}, ${s.comune}`,
        latitudine: s.latitudine?.toNumber() ?? null,
        longitudine: s.longitudine?.toNumber() ?? null,
      }
    })
  }

  /**
   * Zone dell'azienda per comune scritto come sulla sede (nome normalizzato e provincia). Una zona con il
   * codice vecchio prende le sedi sul nuovo e viceversa; il codice proprio di una riga vince.
   */
  private async zonePerComune(tx: Tx, tenantId: string): Promise<Map<string, Zona>> {
    const righe = await tx.zonaGiroComune.findMany({
      where: { tenantId },
      orderBy: { codiceIstat: 'asc' },
      select: { codiceIstat: true, zona: { select: { id: true, giorniSettimana: true } } },
    })
    const zone = new Map(
      righe.map(r => [
        r.codiceIstat,
        { id: r.zona.id, giorni: mascheraInGiorni(r.zona.giorniSettimana) },
      ])
    )
    // Catalogo ISTAT globale: nessuna relazione, si legge a parte.
    const select = { code: true, name: true, provinciaSigla: true, sostituitoDa: true }
    const inZona = await tx.istatComune.findMany({
      where: { code: { in: [...zone.keys()] } },
      orderBy: { code: 'asc' },
      select,
    })
    const perAttuale = new Map<string, Zona>()
    for (const c of inZona) {
      const attuale = codiceAttuale(c)
      const zona = zone.get(attuale) ?? perAttuale.get(attuale) ?? zone.get(c.code)
      if (zona) perAttuale.set(attuale, zona)
    }
    const attuali = [...perAttuale.keys()]
    const comuni = await tx.istatComune.findMany({
      where: { OR: [{ code: { in: attuali } }, { sostituitoDa: { in: attuali } }] },
      orderBy: { code: 'asc' },
      select,
    })
    const chiave = (c: (typeof comuni)[number]) => chiaveComune(c.name, c.provinciaSigla)
    const risultato = new Map<string, Zona>()
    for (const c of comuni) {
      const zona = perAttuale.get(codiceAttuale(c))
      if (zona) risultato.set(chiave(c), zona)
    }
    // Le righe nominate in una zona restano nella loro; a parità di nome vince quella attuale.
    const dirette = [...inZona].sort((a, b) => Number(!a.sostituitoDa) - Number(!b.sostituitoDa))
    for (const c of dirette) {
      const zona = zone.get(c.code)
      if (zona) risultato.set(chiave(c), zona)
    }
    return risultato
  }
}

/** Il FIR vince: un ritiro con FIR attivo non si sblocca. */
function motivoDelBlocco(
  r: RigaRitiro,
  sbloccati: ReadonlySet<string>
): BloccoRitiro['motivo'] | null {
  if (r.firs.length > 0) return 'FIR'
  return origineEffettiva(r) === 'MANUALE' && !sbloccati.has(r.id) ? 'MANUALE' : null
}

function pianificabile(
  r: RigaRitiro,
  sbloccati: ReadonlySet<string>,
  zone: ReadonlyMap<string, Zona>,
  giorno: number
): RitiroPianificabile {
  const motivo = motivoDelBlocco(r, sbloccati)
  const zona = zone.get(chiaveComune(r.produttoreSede.comune, r.produttoreSede.provincia))
  return {
    id: r.id,
    creatoIl: r.createdAt.toISOString(),
    trasportatoreId: r.trasportatoreId,
    punto: punto(r.produttoreSede),
    kg: quantitaInKg(r.quantitaPresunta.toNumber(), r.unita),
    adr: eRitiroAdr(r.cerCode),
    fascia: r.fascia,
    zonaId: zona?.id ?? null,
    fuoriGiornoZona: zona !== undefined && !zona.giorni.includes(giorno),
    blocco: motivo && {
      motivo,
      automezzoId: r.automezzoId,
      autistaId: r.autistaId,
      ordineGiro: r.ordineGiro,
    },
  }
}

function inAnteprima(r: RigaRitiro, sbloccati: ReadonlySet<string>): RitiroInAnteprima {
  const motivoBlocco = motivoDelBlocco(r, sbloccati)
  const s = r.produttoreSede
  const quantita = r.quantitaPresunta.toNumber()
  return {
    ritiroId: r.id,
    versione: r.firs.length > 0 ? VERSIONE_CON_FIR : r.versione,
    trasportatoreId: r.trasportatoreId,
    motivoBlocco,
    autistaSalvato: motivoBlocco !== null && r.autistaId !== null,
    produttore: r.produttore.ditta.ragioneSociale,
    sedeId: s.id,
    sede: s.denominazione || `${s.via} ${s.civico}`,
    comune: s.comune,
    cerCode: r.cerCode,
    descrizione: r.descrizione,
    quantita,
    unita: r.unita,
    kg: quantitaInKg(quantita, r.unita),
    adr: eRitiroAdr(r.cerCode),
    fascia: r.fascia,
    latitudine: s.latitudine?.toNumber() ?? null,
    longitudine: s.longitudine?.toNumber() ?? null,
  }
}
