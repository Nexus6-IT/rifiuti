// Zone di raccolta: comuni, giorni e mezzi preferiti. Un comune sta in al più una zona dell'azienda.
import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { mascheraInGiorni, normalizzaZona, type ValoriZona } from './zone.input'
import {
  ComuneGiaInZonaError,
  ZonaDatiNonValidiError,
  ZonaModificataError,
  ZonaNomeDuplicatoError,
  ZonaNonTrovataError,
  type DatiZona,
  type ZonaVista,
} from './zone.tipi'
import { codiceAttuale } from '../../reference-data/comune-attuale'

type Tx = Prisma.TransactionClient

/** Modello della violazione di unicità (`ZonaGiro` = nome, `ZonaGiroComune` = comune), o `null`. */
const unicitaViolata = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
    ? err.meta?.modelName
    : null

@Injectable()
export class ZoneService {
  constructor(private readonly prisma: PrismaService) {}

  async elenca(tenantId: string): Promise<ZonaVista[]> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(tx => this.viste(tx, tenantId))
    )
  }

  async crea(tenantId: string, dati: DatiZona): Promise<ZonaVista> {
    const valori = this.valida(dati)
    return this.scrivi(tenantId, valori, null, async tx => {
      await this.verifica(tx, tenantId, valori, null)
      const { id } = await tx.zonaGiro.create({
        data: { tenantId, nome: valori.nome, giorniSettimana: valori.giorniSettimana },
        select: { id: true },
      })
      await this.collega(tx, tenantId, id, valori)
      return this.vista(tx, tenantId, id)
    })
  }

  async aggiorna(
    tenantId: string,
    id: string,
    dati: DatiZona & { versione: number }
  ): Promise<ZonaVista> {
    const valori = this.valida(dati)
    return this.scrivi(tenantId, valori, id, async tx => {
      // Prima l'aggiornamento condizionato: blocca la riga, chi arriva dopo trova la versione nuova.
      const { count } = await tx.zonaGiro.updateMany({
        where: { id, tenantId, versione: dati.versione },
        data: {
          nome: valori.nome,
          giorniSettimana: valori.giorniSettimana,
          versione: { increment: 1 },
        },
      })
      if (count === 0) {
        const esiste = await tx.zonaGiro.findFirst({
          where: { id, tenantId },
          select: { id: true },
        })
        throw esiste ? new ZonaModificataError() : new ZonaNonTrovataError()
      }
      await this.verifica(tx, tenantId, valori, id)
      await tx.zonaGiroComune.deleteMany({ where: { zonaId: id, tenantId } })
      await tx.zonaGiroAutomezzo.deleteMany({ where: { zonaId: id, tenantId } })
      await this.collega(tx, tenantId, id, valori)
      return this.vista(tx, tenantId, id)
    })
  }

  /** Comuni e mezzi preferiti cadono con la zona (FK in cascata). */
  async elimina(tenantId: string, id: string): Promise<void> {
    await nelContestoTenant(tenantId, async () => {
      const { count } = await this.prisma.zonaGiro.deleteMany({ where: { id, tenantId } })
      if (count === 0) throw new ZonaNonTrovataError()
    })
  }

  // --- interni -----------------------------------------------------------------------------

  private valida(dati: DatiZona): ValoriZona {
    const e = normalizzaZona(dati)
    if (!e.ok) throw new ZonaDatiNonValidiError(e.messaggi)
    return e.valori
  }

  /**
   * Transazione di scrittura. Nome già usato: lo dice il database. Comune preso da un altro utente dopo il
   * nostro controllo: si rilegge per dire quale; se intanto si è liberato si riprova, una volta sola.
   */
  private scrivi(
    tenantId: string,
    valori: ValoriZona,
    zonaId: string | null,
    fn: (tx: Tx) => Promise<ZonaVista>
  ): Promise<ZonaVista> {
    return nelContestoTenant(tenantId, async () => {
      try {
        return await this.inFila(tenantId, fn)
      } catch (err) {
        const violata = unicitaViolata(err)
        if (violata === 'ZonaGiro') throw new ZonaNomeDuplicatoError()
        if (violata !== 'ZonaGiroComune') throw err
        await this.prisma.$transaction(tx =>
          this.verificaComuniLiberi(tx, tenantId, valori.codiciIstat, zonaId)
        )
        return this.inFila(tenantId, fn)
      }
    })
  }

  /**
   * Una scrittura di zone per volta in ogni azienda: il vincolo unico e' sul codice esatto e non ferma due
   * salvataggi contemporanei dello stesso comune col codice vecchio e col nuovo.
   */
  private inFila(tenantId: string, fn: (tx: Tx) => Promise<ZonaVista>): Promise<ZonaVista> {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`zone_giro:${tenantId}`}, 0))`
      return fn(tx)
    })
  }

  private async verifica(
    tx: Tx,
    tenantId: string,
    v: ValoriZona,
    zonaId: string | null
  ): Promise<void> {
    const messaggi: string[] = []
    const comuni = await tx.istatComune.count({ where: { code: { in: v.codiciIstat } } })
    if (comuni !== v.codiciIstat.length) messaggi.push('Comune non trovato.')
    const mezzi = await tx.automezzo.count({ where: { tenantId, id: { in: v.automezziIds } } })
    if (mezzi !== v.automezziIds.length) messaggi.push('Automezzo non trovato.')
    if (messaggi.length > 0) throw new ZonaDatiNonValidiError(messaggi)
    await this.verificaComuniLiberi(tx, tenantId, v.codiciIstat, zonaId)
  }

  /**
   * Un comune, con il codice vecchio o con il nuovo, sta in una sola zona. I codici che la zona ha già non
   * si ricontrollano: le zone salvate prima di una sostituzione si devono poter salvare ancora.
   */
  private async verificaComuniLiberi(
    tx: Tx,
    tenantId: string,
    codici: string[],
    zonaId: string | null
  ): Promise<void> {
    const suoi = zonaId
      ? await tx.zonaGiroComune.findMany({
          where: { tenantId, zonaId },
          select: { codiceIstat: true },
        })
      : []
    const giaSuoi = new Set(suoi.map(c => c.codiceIstat))
    const nuovi = codici.filter(c => !giaSuoi.has(c))
    const occupato = await tx.zonaGiroComune.findFirst({
      where: {
        tenantId,
        codiceIstat: { in: await this.equivalenti(tx, nuovi) },
        ...(zonaId ? { NOT: { zonaId } } : {}),
      },
      orderBy: { codiceIstat: 'asc' },
      select: { codiceIstat: true, zona: { select: { nome: true } } },
    })
    if (!occupato) return
    const comune = await tx.istatComune.findUnique({
      where: { code: occupato.codiceIstat },
      select: { name: true },
    })
    throw new ComuneGiaInZonaError(comune?.name ?? occupato.codiceIstat, occupato.zona.nome)
  }

  /** I codici dati, più ogni altro codice del catalogo che oggi indica lo stesso comune. */
  private async equivalenti(tx: Tx, codici: string[]): Promise<string[]> {
    const dati = await tx.istatComune.findMany({
      where: { code: { in: codici } },
      select: { code: true, sostituitoDa: true },
    })
    const attuali = dati.map(codiceAttuale)
    const stessi = await tx.istatComune.findMany({
      where: { OR: [{ code: { in: attuali } }, { sostituitoDa: { in: attuali } }] },
      select: { code: true },
    })
    return [...new Set([...codici, ...stessi.map(c => c.code)])]
  }

  private async collega(tx: Tx, tenantId: string, zonaId: string, v: ValoriZona): Promise<void> {
    await tx.zonaGiroComune.createMany({
      data: v.codiciIstat.map(codiceIstat => ({ zonaId, tenantId, codiceIstat })),
    })
    await tx.zonaGiroAutomezzo.createMany({
      data: v.automezziIds.map(automezzoId => ({ zonaId, tenantId, automezzoId })),
    })
  }

  private async vista(tx: Tx, tenantId: string, id: string): Promise<ZonaVista> {
    const [vista] = await this.viste(tx, tenantId, id)
    return vista
  }

  private async viste(tx: Tx, tenantId: string, id?: string): Promise<ZonaVista[]> {
    const righe = await tx.zonaGiro.findMany({
      where: { tenantId, ...(id ? { id } : {}) },
      include: {
        comuni: { select: { codiceIstat: true } },
        automezzi: { select: { automezzo: { select: { id: true, targa: true } } } },
      },
    })
    // Catalogo ISTAT globale: nessuna relazione, si legge a parte.
    const catalogo = await tx.istatComune.findMany({
      where: { code: { in: righe.flatMap(r => r.comuni.map(c => c.codiceIstat)) } },
      select: { code: true, name: true, provinciaSigla: true },
    })
    const comuni = new Map(catalogo.map(c => [c.code, c]))
    return righe
      .map(r => ({
        id: r.id,
        nome: r.nome,
        giorni: mascheraInGiorni(r.giorniSettimana),
        comuni: r.comuni
          .map(({ codiceIstat }) => ({
            codiceIstat,
            nome: comuni.get(codiceIstat)?.name ?? codiceIstat,
            provincia: comuni.get(codiceIstat)?.provinciaSigla ?? '',
          }))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'it')),
        automezziPreferiti: r.automezzi
          .map(a => a.automezzo)
          .sort((a, b) => a.targa.localeCompare(b.targa, 'it')),
        versione: r.versione,
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'it'))
  }
}
