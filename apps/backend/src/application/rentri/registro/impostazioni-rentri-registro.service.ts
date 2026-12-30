/**
 * Impostazioni del registro per la trasmissione a RENTRI (F2-9, D13): identificativo del registro,
 * invio automatico e verifica di allineamento.
 *
 * - Solo ADMIN (ruolo effettivo nell'azienda selezionata) modifica; la lettura e' libera.
 * - Cambiare o togliere l'identificativo e' vietato se il registro ha annotazioni gia' partite
 *   verso RENTRI (`IN_INVIO`, `ATTESA_ESITO`, `INCERTA`, `TRASMESSA`) o dichiarate presenti
 *   (`GIA_SU_RENTRI`): finirebbero attribuite a un altro registro. Le sole `RIFIUTATA` non pesano.
 * - Attivare l'invio automatico imposta `invio_rentri_automatico_dal` a ORA (nessun invio
 *   retroattivo, D3); riattivarlo non sposta la data; spegnerlo la azzera.
 * - L'audit ha prima/dopo di identificativo e data, mai dati personali.
 */
import { Injectable } from '@nestjs/common'
import { Prisma, type StatoTrasmissioneRentri } from '@prisma/client'
import { LoggerService } from '../../../core/logger/logger.service'
import { TenantContext } from '../../../core/context/tenant-context'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { RentriRegistriClient } from '../../../infrastructure/rentri/rentri-registri.client'
import { RegistroNonTrovatoError } from '../../registro/registri.service'
import {
  annotazioniPiuVecchieDaTrasmettere,
  scadenzaTrasmissione,
  type ScadenzaTrasmissione,
} from './scadenza-trasmissione-rentri'
import {
  IdentificativoGiaUsatoError,
  IdentificativoRegistroNonValidoError,
  RichiestaTrasmissioneNonValidaError,
  TrasmissioneNonModificabileError,
  richiediAmministratore,
} from './errori-azioni-rentri-registro'

type Tx = Prisma.TransactionClient

const FORMATO_IDENTIFICATIVO_REGISTRO = /^R[0-9A-Z]{10}$/
const STATI_GIA_PARTITI: StatoTrasmissioneRentri[] = [
  'IN_INVIO',
  'ATTESA_ESITO',
  'INCERTA',
  'TRASMESSA',
  'GIA_SU_RENTRI',
]

export interface ImpostazioniRegistro {
  registroId: string
  descrizione: string
  identificativoRentri: string | null
  invioAutomatico: boolean
  invioAutomaticoDal: Date | null
  /** Conteggio delle righe di trasmissione per stato. */
  perStato: Partial<Record<StatoTrasmissioneRentri, number>>
  /** Movimenti del registro senza riga di trasmissione (mai trasmessi ne' accodati). */
  nonTrasmessi: number
  /** Righe `DA_TRASMETTERE` escluse dall'invio automatico da un ADMIN (comprese in `perStato.DA_TRASMETTERE`). */
  escluse: number
  /**
   * I9: righe importate sbloccate e ancora ferme (comprese in `perStato.DA_TRASMETTERE`, non in `escluse`):
   * partono solo con «Trasmetti ora».
   */
  importatiFermi: number
  /** L'azienda ha una credenziale RENTRI configurata. */
  haCertificato: boolean
  /**
   * Termine indicativo della trasmissione mensile (E0): fine del mese successivo a quello della
   * piu' vecchia annotazione non ancora confermata da RENTRI. `null` se il registro non ha
   * l'identificativo RENTRI o non ha annotazioni da trasmettere. Fonte normativa secondaria:
   * vedi `scadenza-trasmissione-rentri.ts`.
   */
  scadenzaTrasmissione: ScadenzaTrasmissione | null
  /** Numero di iscrizione RENTRI della sede del registro (`null` se il registro non ha una sede). */
  numIscrSito: string | null
  /** eREGI E2: attivita' e codici R/D del registro su RENTRI (vuote = dettaglio non noto). */
  rentriAttivita: string[]
  rentriAttivitaRecSmalt: string[]
  /** eREGI E2: l'apertura su RENTRI e' stata richiesta e l'esito non e' ancora noto. */
  aperturaInCorso: boolean
  /** eREGI E2: registro chiuso su RENTRI (niente piu' invii). */
  rentriChiusoIl: Date | null
  /** eREGI E3: chiusura richiesta a RENTRI e non ancora confermata (invii gia' fermi). */
  chiusuraInCorso: boolean
}

/** Dati letti da RENTRI che il collegamento salva insieme all'identificativo (E2). */
export interface DatiCollegamentoRentri {
  attivita: string[]
  attivitaRecSmalt: string[]
  sincronizzatoIl: Date
  /** Per l'audit: come e' avvenuto il collegamento. */
  origine: 'COLLEGAMENTO' | 'APERTURA' | 'APERTURA_RISOLTA'
  /** Apertura (o sua risoluzione): la prenotazione per cui si salva. */
  prenotataIl?: Date | null
}

export interface Allineamento {
  locali: number
  /** `TRASMESSA` + `GIA_SU_RENTRI` dell'anno. */
  trasmessi: number
  /** Registrazioni dell'anno su RENTRI; `null` se RENTRI non ha risposto. */
  suRentri: number | null
}

@Injectable()
export class ImpostazioniRentriRegistroService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: RentriRegistriClient,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ImpostazioniRentriRegistroService')
  }

  private nelTenant<R>(tenantId: string, fn: (tx: Tx) => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, async () => await this.prisma.$transaction(fn))
  }

  private termine(
    identificativoRentri: string | null,
    piuVecchia: Date | undefined,
    adesso: Date
  ): ScadenzaTrasmissione | null {
    // Senza identificativo il registro non e' collegato a RENTRI: nessun obbligo da mostrare.
    if (identificativoRentri === null || piuVecchia === undefined) return null
    return scadenzaTrasmissione([piuVecchia], adesso)
  }

  async leggi(tenantId: string): Promise<ImpostazioniRegistro[]> {
    return this.nelTenant(tenantId, async tx => {
      const registri = await tx.registroRifiuti.findMany({
        where: { tenantId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          descrizione: true,
          identificativoRentri: true,
          invioRentriAutomaticoDal: true,
          rentriAttivita: true,
          rentriAttivitaRecSmalt: true,
          rentriAperturaRichiestaIl: true,
          rentriChiusoIl: true,
          rentriChiusuraRichiestaIl: true,
          unitaLocale: { select: { numIscrSito: true } },
        },
      })
      const gruppi = await tx.movimentoTrasmissioneRentri.groupBy({
        by: ['registroId', 'stato'],
        where: { tenantId },
        _count: { _all: true },
      })
      const escluse = await tx.movimentoTrasmissioneRentri.groupBy({
        by: ['registroId'],
        where: { tenantId, esclusoIl: { not: null }, origine: { not: 'IMPORTAZIONE' } },
        _count: { _all: true },
      })
      const importatiFermi = await tx.movimentoTrasmissioneRentri.groupBy({
        by: ['registroId'],
        where: {
          tenantId,
          esclusoIl: { not: null },
          origine: 'IMPORTAZIONE',
          stato: 'DA_TRASMETTERE',
        },
        _count: { _all: true },
      })
      const nonTrasmessi = await tx.wasteMovement.groupBy({
        by: ['registroId'],
        where: { tenantId, trasmissioneRentri: null },
        _count: { _all: true },
      })
      const credenziale = await tx.rentriCredential.findFirst({
        where: { tenantId },
        select: { id: true },
      })
      const piuVecchie = await annotazioniPiuVecchieDaTrasmettere(tx, tenantId)
      const adesso = new Date()
      return registri.map(r => {
        const perStato: Partial<Record<StatoTrasmissioneRentri, number>> = {}
        for (const g of gruppi.filter(x => x.registroId === r.id)) perStato[g.stato] = g._count._all
        return {
          registroId: r.id,
          descrizione: r.descrizione,
          identificativoRentri: r.identificativoRentri,
          invioAutomatico: r.invioRentriAutomaticoDal !== null,
          invioAutomaticoDal: r.invioRentriAutomaticoDal,
          perStato,
          nonTrasmessi: nonTrasmessi.find(x => x.registroId === r.id)?._count._all ?? 0,
          escluse: escluse.find(x => x.registroId === r.id)?._count._all ?? 0,
          importatiFermi: importatiFermi.find(x => x.registroId === r.id)?._count._all ?? 0,
          haCertificato: credenziale !== null,
          scadenzaTrasmissione: this.termine(r.identificativoRentri, piuVecchie.get(r.id), adesso),
          numIscrSito: r.unitaLocale?.numIscrSito ?? null,
          rentriAttivita: r.rentriAttivita,
          rentriAttivitaRecSmalt: r.rentriAttivitaRecSmalt,
          aperturaInCorso: r.rentriAperturaRichiestaIl !== null,
          rentriChiusoIl: r.rentriChiusoIl,
          chiusuraInCorso: r.rentriChiusuraRichiestaIl !== null && r.rentriChiusoIl === null,
        }
      })
    })
  }

  /**
   * @param dati `identificativoRentri`: assente = invariato, `null`/vuoto = toglie.
   *   `invioAutomatico`: assente = invariato.
   *   `collegamento` (solo use case di E2, identificativo verificato su RENTRI): salva attivita',
   *   sincronizzazione e azzera la prenotazione dell'apertura. Senza, un cambio di identificativo
   *   azzera i dati letti da RENTRI (non piu' validi) e, se un'apertura e' in corso, e' rifiutato.
   * @throws RuoloNonAutorizzatoRentriError (403) se il ruolo effettivo non e' ADMIN
   * @throws IdentificativoRegistroNonValidoError (400) formato errato o automatico senza identificativo
   * @throws TrasmissioneNonModificabileError (409) cambio con annotazioni gia' partite
   * @throws IdentificativoGiaUsatoError (409) identificativo di un altro registro dell'azienda
   */
  async imposta(
    tenantId: string,
    utenteId: string,
    ruolo: string,
    registroId: string,
    dati: {
      identificativoRentri?: string | null
      invioAutomatico?: boolean
      collegamento?: DatiCollegamentoRentri
    }
  ): Promise<ImpostazioniRegistro> {
    richiediAmministratore(ruolo)

    let nuovoIdentificativo: string | null | undefined
    if (dati.identificativoRentri !== undefined) {
      const grezzo = (dati.identificativoRentri ?? '').trim().toUpperCase()
      if (grezzo === '') nuovoIdentificativo = null
      else if (!FORMATO_IDENTIFICATIVO_REGISTRO.test(grezzo)) {
        throw new IdentificativoRegistroNonValidoError(
          "L'identificativo del registro RENTRI e' la lettera R seguita da 10 lettere maiuscole o cifre."
        )
      } else nuovoIdentificativo = grezzo
    }

    try {
      await this.nelTenant(tenantId, async tx => {
        if (dati.collegamento || nuovoIdentificativo !== undefined) {
          // Stessa chiave della prenotazione di `apri`: collegare, inserire a mano, aprire e
          // risolvere un esito incerto si serializzano (nessuno sovrascrive il collegamento di un
          // altro, e l'inserimento a mano vede la prenotazione appena scritta).
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro-apertura|' + registroId}))`
        }
        const registro = await tx.registroRifiuti.findFirst({
          where: { id: registroId, tenantId },
          select: {
            identificativoRentri: true,
            invioRentriAutomaticoDal: true,
            rentriAperturaRichiestaIl: true,
            rentriChiusoIl: true,
            rentriChiusuraRichiestaIl: true,
          },
        })
        if (!registro) throw new RegistroNonTrovatoError()
        if (
          dati.invioAutomatico === true &&
          (registro.rentriChiusoIl !== null || registro.rentriChiusuraRichiestaIl !== null)
        ) {
          throw new TrasmissioneNonModificabileError(
            "Il registro è chiuso su RENTRI: non si può attivare l'invio automatico."
          )
        }

        const identificativoFinale =
          nuovoIdentificativo === undefined ? registro.identificativoRentri : nuovoIdentificativo
        const cambia = identificativoFinale !== registro.identificativoRentri

        // L'apertura (o la sua risoluzione) salva solo se la prenotazione e' ancora la nostra: se
        // nel frattempo qualcuno ha collegato un altro registro non lo si sovrascrive.
        if (dati.collegamento && dati.collegamento.origine !== 'COLLEGAMENTO') {
          // Gia' collegato a questo registro da una verifica parallela o a mano: non si riscrive nulla
          // (chiusura, codici e invio automatico possono essere cambiati nel frattempo).
          if (!cambia) return
          if (
            registro.rentriAperturaRichiestaIl === null ||
            registro.rentriAperturaRichiestaIl.getTime() !==
              dati.collegamento.prenotataIl?.getTime()
          ) {
            throw new TrasmissioneNonModificabileError(
              'Il registro è stato collegato nel frattempo a un altro registro RENTRI.'
            )
          }
        }

        if (cambia) {
          if (registro.rentriAperturaRichiestaIl !== null && !dati.collegamento) {
            throw new TrasmissioneNonModificabileError(
              "L'apertura del registro su RENTRI è in corso o da verificare: usa «Collega» per scegliere il registro, oppure attendi."
            )
          }
          // Stessa chiave di `prenota` (bloccante qui): o la prenotazione di un lotto e' gia'
          // committata (e il conteggio la vede), o parte dopo e legge il nuovo identificativo.
          // Senza il lock un lotto potrebbe partire per il vecchio identificativo mentre cambia.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro|' + registroId}))`
          const partite = await tx.movimentoTrasmissioneRentri.count({
            where: { tenantId, registroId, stato: { in: STATI_GIA_PARTITI } },
          })
          if (partite > 0) {
            throw new TrasmissioneNonModificabileError(
              'Il registro ha già annotazioni trasmesse con questo identificativo: non si può cambiare.'
            )
          }
          if (identificativoFinale !== null) {
            const altro = await tx.registroRifiuti.findFirst({
              where: {
                tenantId,
                identificativoRentri: identificativoFinale,
                id: { not: registroId },
              },
              select: { id: true },
            })
            if (altro) throw new IdentificativoGiaUsatoError()
          }
        }

        let dal = registro.invioRentriAutomaticoDal
        if (dati.invioAutomatico === true) {
          if (identificativoFinale === null) {
            throw new IdentificativoRegistroNonValidoError(
              "Per attivare l'invio automatico serve prima l'identificativo del registro RENTRI."
            )
          }
          if (dal === null) dal = new Date()
        } else if (dati.invioAutomatico === false) {
          dal = null
        } else if (identificativoFinale === null) {
          // Senza identificativo non c'e' nulla da inviare: l'automatico si spegne con lui.
          dal = null
        }

        await tx.registroRifiuti.updateMany({
          where: { id: registroId, tenantId },
          data: {
            identificativoRentri: identificativoFinale,
            invioRentriAutomaticoDal: dal,
            ...(dati.collegamento
              ? {
                  rentriAttivita: dati.collegamento.attivita,
                  rentriAttivitaRecSmalt: dati.collegamento.attivitaRecSmalt,
                  rentriSincronizzatoIl: dati.collegamento.sincronizzatoIl,
                  rentriAperturaRichiestaIl: null,
                  rentriAperturaDescrizione: null,
                  rentriChiusoIl: null,
                  rentriChiusuraRichiestaIl: null,
                }
              : cambia
                ? {
                    // I dati letti dal vecchio registro non valgono per il nuovo.
                    rentriAttivita: [],
                    rentriAttivitaRecSmalt: [],
                    rentriSincronizzatoIl: null,
                    rentriChiusoIl: null,
                    rentriChiusuraRichiestaIl: null,
                  }
                : {}),
          },
        })
        await tx.activityLog.create({
          data: {
            tenantId,
            userId: utenteId,
            action: 'RENTRI_REGISTRO_IMPOSTAZIONI',
            description: 'Impostazioni di trasmissione a RENTRI del registro modificate',
            metadata: {
              registroId,
              prima: {
                identificativoRentri: registro.identificativoRentri,
                invioAutomaticoDal: registro.invioRentriAutomaticoDal,
              },
              dopo: { identificativoRentri: identificativoFinale, invioAutomaticoDal: dal },
              ...(dati.collegamento ? { origine: dati.collegamento.origine } : {}),
            },
          },
        })
      })
    } catch (errore) {
      // Corsa fra due richieste con lo stesso identificativo: il vincolo univoco del database.
      if (errore instanceof Prisma.PrismaClientKnownRequestError && errore.code === 'P2002') {
        throw new IdentificativoGiaUsatoError()
      }
      throw errore
    }

    const lista = await this.leggi(tenantId)
    const registro = lista.find(r => r.registroId === registroId)
    if (!registro) throw new RegistroNonTrovatoError()
    return registro
  }

  /**
   * Confronto, a richiesta, fra le annotazioni locali dell'anno e quelle su RENTRI (una chiamata).
   * Se RENTRI non risponde `suRentri` e' `null`: le due cifre locali restano valide.
   * @throws IdentificativoRegistroNonValidoError se il registro non ha ancora l'identificativo
   */
  async allineamento(tenantId: string, registroId: string, anno: number): Promise<Allineamento> {
    if (!Number.isInteger(anno) || anno < 2000 || anno > 2100) {
      throw new RichiestaTrasmissioneNonValidaError('Anno non valido.')
    }
    const { identificativo, locali, trasmessi } = await this.nelTenant(tenantId, async tx => {
      const registro = await tx.registroRifiuti.findFirst({
        where: { id: registroId, tenantId },
        select: { identificativoRentri: true },
      })
      if (!registro) throw new RegistroNonTrovatoError()
      const [locali, trasmessi] = await Promise.all([
        tx.wasteMovement.count({ where: { tenantId, registroId, progressiveYear: anno } }),
        tx.movimentoTrasmissioneRentri.count({
          where: {
            tenantId,
            registroId,
            stato: { in: ['TRASMESSA', 'GIA_SU_RENTRI'] },
            movimento: { progressiveYear: anno },
          },
        }),
      ])
      return { identificativo: registro.identificativoRentri, locali, trasmessi }
    })
    if (!identificativo) {
      throw new IdentificativoRegistroNonValidoError(
        "Il registro non ha ancora l'identificativo RENTRI: impostarlo prima."
      )
    }
    let suRentri: number | null = null
    try {
      const quanti = await this.client.contaMovimenti(identificativo, { anno }, tenantId)
      suRentri = Number.isInteger(quanti) && quanti >= 0 ? quanti : null
    } catch (errore) {
      this.logger.warn("Conteggio su RENTRI non riuscito: l'allineamento resta parziale", {
        tipo: errore instanceof Error ? errore.name : 'sconosciuto',
      })
    }
    return { locali, trasmessi, suRentri }
  }
}
