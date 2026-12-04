// Credenziale CA-RENTRI per persona (app campo, C1). Il backend NON conosce mai il PIN: salva solo
// il `credentials_id` (non e' un segreto, la chiave sta nell'HSM di RENTRI) dopo averlo verificato
// presso l'ente. Una sola credenziale ATTIVA per persona; la revoca e' un UPDATE, mai un DELETE.
import { Inject, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import type { EsitoStatoCredenzialiFirma } from '../../infrastructure/rentri/rentri-api.client'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import {
  CredenzialePersonaDatiNonValidiError,
  CredenzialePersonaDifformeError,
  CredenzialePersonaEnteNonRaggiungibileError,
  CredenzialePersonaGiaAttivaError,
  CredenzialePersonaInUsoError,
  CredenzialePersonaNonAttivaError,
  CredenzialePersonaNonTrovataError,
  CredenzialePersonaNonTrovataPressoEnteError,
  CredenzialePersonaRevocataError,
  CredenzialePersonaUtenteNonTrovatoError,
} from './errori-credenziali-persona'

/** Porta verso l'ente: solo cio' che serve (permette un doppio nei test senza importare il client). */
export interface StatoCredenzialiFirmaPorta {
  leggiStatoCredenzialiFirma(
    tenantId: string,
    credentialsId: string
  ): Promise<EsitoStatoCredenzialiFirma>
}
export const STATO_CREDENZIALI_FIRMA = Symbol('STATO_CREDENZIALI_FIRMA')

/** Porta verso la credenziale dell'azienda (solo il `credentials_id`, mai il resto). */
export interface CredenzialeAziendaPorta {
  getCredentialsIdFirmaRemota(tenantId: string): Promise<string | null>
}
export const CREDENZIALE_AZIENDA_FIRMA = Symbol('CREDENZIALE_AZIENDA_FIRMA')

export const AZIONE_REGISTRATA = 'CREDENZIALE_FIRMA_PERSONA_REGISTRATA'
export const AZIONE_SOSTITUITA = 'CREDENZIALE_FIRMA_PERSONA_SOSTITUITA'
export const AZIONE_REVOCATA = 'CREDENZIALE_FIRMA_PERSONA_REVOCATA'
export const AZIONE_VERIFICATA = 'CREDENZIALE_FIRMA_PERSONA_VERIFICATA'
export const AZIONE_REVOCATA_AUTOMATICA = 'CREDENZIALE_FIRMA_PERSONA_REVOCATA_AUTOMATICA'

export type OrigineCredenzialeFirma = 'PERSONA' | 'AZIENDA' | 'NESSUNA'

export interface CredenzialePersonaVista {
  id: string
  utenteId: string
  nome: string
  /** `******123`: mai il codice completo in elenco. */
  credentialsIdMascherato: string
  stato: 'ATTIVA' | 'REVOCATA'
  statoEnte: string | null
  sitiAbilitati: number | null
  verificataIl: string
  creataIl: string
  revocataIl: string | null
  motivoRevoca: string | null
  sostituisceId: string | null
  /** Avvisi non bloccanti (es. nessuna unita' locale abilitata). */
  avvisi: string[]
}

export interface CredenzialePersonaDettaglio extends CredenzialePersonaVista {
  /** Il codice completo, solo nel dettaglio (rotte ADMIN). */
  credentialsId: string
}

export interface MiaCredenzialeFirma {
  presente: boolean
  origine: OrigineCredenzialeFirma
  /** Ultime 3 cifre del codice con cui firmerai, mai il codice intero. */
  finale: string | null
  verificataIl: string | null
}

/** `credentials_id` mascherato: solo le ultime 3 cifre. */
export const mascheraCredentialsId = (id: string): string => `******${id.slice(-3)}`

const ultime3 = (id: string): string => id.slice(-3)

/** Normalizza un codice fiscale per il confronto (maiuscolo, senza spazi). */
export const normalizzaCodiceFiscale = (cf: string | null | undefined): string =>
  (cf ?? '').replace(/\s+/g, '').toUpperCase()

const FORMATO_CREDENTIALS_ID = /^[A-Za-z0-9]{9}$/

type Riga = {
  id: string
  utenteId: string
  credentialsId: string
  stato: string
  statoEnte: string | null
  sitiAbilitati: number | null
  verificataIl: Date
  creataIl: Date
  revocataIl: Date | null
  motivoRevoca: string | null
  sostituisceId: string | null
  utente?: { firstName: string; lastName: string }
}

const eUnicita = (err: unknown): err is Prisma.PrismaClientKnownRequestError =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'

@Injectable()
export class CredenzialiFirmaPersonaService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STATO_CREDENZIALI_FIRMA) private readonly ente: StatoCredenzialiFirmaPorta,
    @Inject(CREDENZIALE_AZIENDA_FIRMA) private readonly azienda: CredenzialeAziendaPorta
  ) {}

  // --- letture -----------------------------------------------------------------------------

  async elenca(
    tenantId: string,
    opzioni: { utenteId?: string } = {}
  ): Promise<CredenzialePersonaVista[]> {
    return nelContestoTenant(tenantId, async () => {
      const righe = await this.prisma.credenzialeFirmaPersona.findMany({
        where: { tenantId, ...(opzioni.utenteId ? { utenteId: opzioni.utenteId } : {}) },
        include: { utente: { select: { firstName: true, lastName: true } } },
        // Le ATTIVE per prime ('ATTIVA' < 'REVOCATA' < 'SOSTITUITA'): il take non le taglia mai.
        orderBy: [{ stato: 'asc' }, { creataIl: 'desc' }, { id: 'asc' }],
        take: 500,
      })
      return righe.map(r => this.vista(r))
    })
  }

  async dettaglio(tenantId: string, id: string): Promise<CredenzialePersonaDettaglio> {
    return nelContestoTenant(tenantId, async () => {
      const r = await this.prisma.credenzialeFirmaPersona.findFirst({
        where: { id, tenantId },
        include: { utente: { select: { firstName: true, lastName: true } } },
      })
      if (!r) throw new CredenzialePersonaNonTrovataError()
      return { ...this.vista(r), credentialsId: r.credentialsId }
    })
  }

  /** Con quale credenziale firmera' questa persona: la sua, quella dell'azienda o nessuna. */
  async mia(tenantId: string, utenteId: string): Promise<MiaCredenzialeFirma> {
    return nelContestoTenant(tenantId, async () => {
      const personale = await this.prisma.credenzialeFirmaPersona.findFirst({
        where: { tenantId, utenteId, stato: 'ATTIVA' },
        select: { credentialsId: true, verificataIl: true },
      })
      if (personale) {
        return {
          presente: true,
          origine: 'PERSONA',
          finale: ultime3(personale.credentialsId),
          verificataIl: personale.verificataIl.toISOString(),
        }
      }
      const aziendale = await this.azienda.getCredentialsIdFirmaRemota(tenantId)
      if (aziendale) {
        return {
          presente: true,
          origine: 'AZIENDA',
          finale: ultime3(aziendale),
          verificataIl: null,
        }
      }
      return { presente: false, origine: 'NESSUNA', finale: null, verificataIl: null }
    })
  }

  /**
   * Chi firma una sessione (banner «In attesa della conferma di…»): la persona con la sua credenziale
   * oppure l'azienda. Solo il nome, mai il codice ne' il codice fiscale.
   */
  async firmatario(
    tenantId: string,
    credenzialePersonaId: string | null
  ): Promise<{ origine: 'PERSONA' | 'AZIENDA'; nome: string | null }> {
    if (!credenzialePersonaId) return { origine: 'AZIENDA', nome: null }
    return nelContestoTenant(tenantId, async () => {
      const r = await this.prisma.credenzialeFirmaPersona.findFirst({
        where: { id: credenzialePersonaId, tenantId },
        select: { utente: { select: { firstName: true, lastName: true } } },
      })
      return {
        origine: 'PERSONA' as const,
        nome: r ? `${r.utente.firstName} ${r.utente.lastName}`.trim() : null,
      }
    })
  }

  // --- scritture ---------------------------------------------------------------------------

  async registra(
    tenantId: string,
    operatoreId: string,
    dati: { utenteId: string; credentialsId: string }
  ): Promise<CredenzialePersonaVista> {
    const credentialsId = this.validaCodice(dati.credentialsId)
    return nelContestoTenant(tenantId, async () => {
      const utente = await this.utenteAttivo(tenantId, dati.utenteId)
      // Verifica presso l'ente PRIMA di aprire la transazione: nessuna transazione tenuta aperta
      // durante una chiamata di rete, e se l'ente non risponde non si salva nulla (D4).
      const esito = await this.verificaPresso(tenantId, credentialsId, utente.fiscalCode)
      try {
        const riga = await this.prisma.$transaction(async tx => {
          const attiva = await tx.credenzialeFirmaPersona.findFirst({
            where: { tenantId, utenteId: utente.id, stato: 'ATTIVA' },
            select: { id: true },
          })
          if (attiva) throw new CredenzialePersonaGiaAttivaError()
          const creata = await tx.credenzialeFirmaPersona.create({
            data: {
              tenantId,
              utenteId: utente.id,
              credentialsId,
              verificataIl: new Date(),
              statoEnte: esito.stato,
              sitiAbilitati: esito.siti,
              creataDa: operatoreId,
            },
            include: { utente: { select: { firstName: true, lastName: true } } },
          })
          await this.audit(tx, tenantId, operatoreId, AZIONE_REGISTRATA, {
            descrizione: 'Credenziale di firma personale collegata',
            credenzialePersonaId: creata.id,
            utenteId: utente.id,
            finale: ultime3(credentialsId),
            esito: 'OK',
            sitiAbilitati: esito.siti,
          })
          return creata
        })
        return this.vista(riga)
      } catch (err) {
        throw await this.traduciUnicita(err, tenantId, utente.id, credentialsId)
      }
    })
  }

  async sostituisci(
    tenantId: string,
    operatoreId: string,
    id: string,
    dati: { credentialsId: string }
  ): Promise<CredenzialePersonaVista> {
    const credentialsId = this.validaCodice(dati.credentialsId)
    return nelContestoTenant(tenantId, async () => {
      const vecchia = await this.prisma.credenzialeFirmaPersona.findFirst({
        where: { id, tenantId },
        include: { utente: { select: { firstName: true, lastName: true, fiscalCode: true } } },
      })
      if (!vecchia) throw new CredenzialePersonaNonTrovataError()
      if (vecchia.stato !== 'ATTIVA') throw new CredenzialePersonaRevocataError()
      const esito = await this.verificaPresso(tenantId, credentialsId, vecchia.utente.fiscalCode)
      try {
        const riga = await this.prisma.$transaction(async tx => {
          // Revoca in modo condizionale: due sostituzioni concorrenti non passano entrambe.
          const aggiornate = await tx.credenzialeFirmaPersona.updateMany({
            where: { id, tenantId, stato: 'ATTIVA' },
            data: {
              stato: 'REVOCATA',
              revocataIl: new Date(),
              revocataDa: operatoreId,
              motivoRevoca: 'sostituita',
            },
          })
          if (aggiornate.count !== 1) throw new CredenzialePersonaRevocataError()
          const nuova = await tx.credenzialeFirmaPersona.create({
            data: {
              tenantId,
              utenteId: vecchia.utenteId,
              credentialsId,
              verificataIl: new Date(),
              statoEnte: esito.stato,
              sitiAbilitati: esito.siti,
              sostituisceId: vecchia.id,
              creataDa: operatoreId,
            },
            include: { utente: { select: { firstName: true, lastName: true } } },
          })
          await this.audit(tx, tenantId, operatoreId, AZIONE_SOSTITUITA, {
            descrizione: 'Credenziale di firma personale sostituita',
            credenzialePersonaId: nuova.id,
            sostituisceId: vecchia.id,
            utenteId: vecchia.utenteId,
            finale: ultime3(credentialsId),
            finalePrecedente: ultime3(vecchia.credentialsId),
            esito: 'OK',
          })
          return nuova
        })
        return this.vista(riga)
      } catch (err) {
        throw await this.traduciUnicita(err, tenantId, vecchia.utenteId, credentialsId)
      }
    })
  }

  /** Revoca a mano. Idempotente: una credenziale gia' revocata resta com'e', senza nuovo audit. NON chiama l'ente. */
  async revoca(
    tenantId: string,
    operatoreId: string,
    id: string,
    motivo?: string | null
  ): Promise<CredenzialePersonaVista> {
    const motivoPulito = (motivo ?? '').trim().slice(0, 200) || null
    return nelContestoTenant(tenantId, async () =>
      this.prisma.$transaction(async tx => {
        const r = await tx.credenzialeFirmaPersona.findFirst({
          where: { id, tenantId },
          include: { utente: { select: { firstName: true, lastName: true } } },
        })
        if (!r) throw new CredenzialePersonaNonTrovataError()
        if (r.stato === 'REVOCATA') return this.vista(r)
        const aggiornate = await tx.credenzialeFirmaPersona.updateMany({
          where: { id, tenantId, stato: 'ATTIVA' },
          data: {
            stato: 'REVOCATA',
            revocataIl: new Date(),
            revocataDa: operatoreId,
            motivoRevoca: motivoPulito,
          },
        })
        const corrente = await tx.credenzialeFirmaPersona.findFirstOrThrow({
          where: { id, tenantId },
          include: { utente: { select: { firstName: true, lastName: true } } },
        })
        if (aggiornate.count === 1) {
          await this.audit(tx, tenantId, operatoreId, AZIONE_REVOCATA, {
            descrizione: 'Credenziale di firma personale revocata',
            credenzialePersonaId: id,
            utenteId: r.utenteId,
            finale: ultime3(r.credentialsId),
            esito: 'OK',
          })
        }
        return this.vista(corrente)
      })
    )
  }

  /**
   * Rilegge lo stato presso l'ente. Se l'ente la dichiara non piu' attiva (Revocato, Inattivo, o
   * sparita) la revoca da sola, con audit dedicato; altrimenti aggiorna la data di verifica.
   */
  async verificaOra(
    tenantId: string,
    operatoreId: string,
    id: string
  ): Promise<CredenzialePersonaVista> {
    return nelContestoTenant(tenantId, async () => {
      const r = await this.prisma.credenzialeFirmaPersona.findFirst({
        where: { id, tenantId },
        include: { utente: { select: { firstName: true, lastName: true, fiscalCode: true } } },
      })
      if (!r) throw new CredenzialePersonaNonTrovataError()
      if (r.stato !== 'ATTIVA') throw new CredenzialePersonaRevocataError()

      let esito: EsitoStatoCredenzialiFirma
      try {
        esito = await this.ente.leggiStatoCredenzialiFirma(tenantId, r.credentialsId)
      } catch {
        throw new CredenzialePersonaEnteNonRaggiungibileError()
      }
      const attivaPresso =
        esito.esito === 'TROVATA' &&
        esito.stato === 'Attivo' &&
        !esito.abbinataSoloSoggetto &&
        normalizzaCodiceFiscale(esito.userName) === normalizzaCodiceFiscale(r.utente.fiscalCode)
      // 403 (non consentita) e 400 (non valida) non provano che la credenziale sia revocata: non si
      // revoca per un'incertezza.
      if (esito.esito === 'NON_CONSENTITA' || esito.esito === 'NON_VALIDA')
        throw new CredenzialePersonaEnteNonRaggiungibileError()

      return this.prisma.$transaction(async tx => {
        if (attivaPresso && esito.esito === 'TROVATA') {
          const agg = await tx.credenzialeFirmaPersona.update({
            where: { id_tenantId: { id, tenantId } },
            data: { verificataIl: new Date(), statoEnte: esito.stato, sitiAbilitati: esito.siti },
            include: { utente: { select: { firstName: true, lastName: true } } },
          })
          await this.audit(tx, tenantId, operatoreId, AZIONE_VERIFICATA, {
            descrizione: 'Credenziale di firma personale verificata presso l’ente',
            credenzialePersonaId: id,
            utenteId: r.utenteId,
            finale: ultime3(r.credentialsId),
            esito: 'ATTIVA',
          })
          return this.vista(agg)
        }
        const statoEnte = esito.esito === 'TROVATA' ? esito.stato : 'NON_TROVATA'
        // Condizionale: se in concorrenza qualcun altro l'ha gia' revocata o sostituita, non si
        // sovrascrive nulla e non si scrive un secondo audit.
        const { count } = await tx.credenzialeFirmaPersona.updateMany({
          where: { id, tenantId, stato: 'ATTIVA' },
          data: {
            stato: 'REVOCATA',
            revocataIl: new Date(),
            revocataDa: operatoreId,
            motivoRevoca: 'non più attiva presso l’ente',
            verificataIl: new Date(),
            statoEnte,
          },
        })
        const agg = await tx.credenzialeFirmaPersona.findFirstOrThrow({
          where: { id, tenantId },
          include: { utente: { select: { firstName: true, lastName: true } } },
        })
        if (count !== 1) return this.vista(agg)
        await this.audit(tx, tenantId, operatoreId, AZIONE_REVOCATA_AUTOMATICA, {
          descrizione: 'Credenziale di firma personale revocata: non più attiva presso l’ente',
          credenzialePersonaId: id,
          utenteId: r.utenteId,
          finale: ultime3(r.credentialsId),
          esito: 'NON_ATTIVA_PRESSO_ENTE',
          statoEnte,
        })
        return this.vista(agg)
      })
    })
  }

  /**
   * Revoca automatica quando la persona esce dal perimetro (autista disattivato, utente tolto
   * dall'azienda): gira NELLA transazione del chiamante, cosi' o succede tutto o niente.
   * Nessuna credenziale attiva: nessun effetto. Ritorna `true` se ne ha revocata una.
   */
  async revocaPerUtente(
    tx: Prisma.TransactionClient,
    tenantId: string,
    utenteId: string,
    motivo: string,
    operatoreId: string | null
  ): Promise<boolean> {
    const attiva = await tx.credenzialeFirmaPersona.findFirst({
      where: { tenantId, utenteId, stato: 'ATTIVA' },
      select: { id: true, credentialsId: true },
    })
    if (!attiva) return false
    const { count } = await tx.credenzialeFirmaPersona.updateMany({
      where: { id: attiva.id, tenantId, stato: 'ATTIVA' },
      data: {
        stato: 'REVOCATA',
        revocataIl: new Date(),
        revocataDa: operatoreId,
        motivoRevoca: motivo.slice(0, 200),
      },
    })
    if (count !== 1) return false
    await this.audit(tx, tenantId, operatoreId, AZIONE_REVOCATA_AUTOMATICA, {
      descrizione: `Credenziale di firma personale revocata: ${motivo}`,
      credenzialePersonaId: attiva.id,
      utenteId,
      finale: ultime3(attiva.credentialsId),
      esito: 'PERSONA_FUORI_PERIMETRO',
    })
    return true
  }

  // --- interni -----------------------------------------------------------------------------

  private validaCodice(valore: string): string {
    const v = (valore ?? '').trim()
    if (!FORMATO_CREDENTIALS_ID.test(v)) {
      throw new CredenzialePersonaDatiNonValidiError(
        'Il codice della credenziale deve essere di 9 caratteri (lettere e cifre).'
      )
    }
    return v
  }

  /** L'utente esiste nell'azienda e, se e' un autista, e' attivo. */
  private async utenteAttivo(
    tenantId: string,
    utenteId: string
  ): Promise<{ id: string; fiscalCode: string }> {
    const u = await this.prisma.user.findFirst({
      where: { id: utenteId, tenantId },
      select: { id: true, fiscalCode: true, autisti: { select: { attivo: true } } },
    })
    if (!u) throw new CredenzialePersonaUtenteNonTrovatoError()
    if (u.autisti.length > 0 && u.autisti.every(a => !a.attivo)) {
      throw new CredenzialePersonaDatiNonValidiError(
        'La persona risulta disattivata: riattivala prima di collegare una credenziale.'
      )
    }
    return { id: u.id, fiscalCode: u.fiscalCode }
  }

  /**
   * Verifica obbligatoria presso l'ente (D4): stato `Attivo`, codice fiscale uguale a quello della
   * persona, mai una credenziale abbinata al solo soggetto. Ente irraggiungibile = non si salva.
   */
  private async verificaPresso(
    tenantId: string,
    credentialsId: string,
    codiceFiscalePersona: string
  ): Promise<{ stato: string; siti: number }> {
    let esito: EsitoStatoCredenzialiFirma
    try {
      esito = await this.ente.leggiStatoCredenzialiFirma(tenantId, credentialsId)
    } catch {
      throw new CredenzialePersonaEnteNonRaggiungibileError()
    }
    if (esito.esito !== 'TROVATA') throw new CredenzialePersonaNonTrovataPressoEnteError()
    if (esito.abbinataSoloSoggetto) throw new CredenzialePersonaDifformeError('SOLO_SOGGETTO')
    if (esito.stato !== 'Attivo') throw new CredenzialePersonaNonAttivaError()
    const cf = normalizzaCodiceFiscale(esito.userName)
    if (cf === '' || cf !== normalizzaCodiceFiscale(codiceFiscalePersona)) {
      throw new CredenzialePersonaDifformeError('CODICE_FISCALE')
    }
    return { stato: esito.stato, siti: esito.siti }
  }

  /**
   * Una violazione degli indici unici parziali non dice quale (Prisma non riporta il vincolo):
   * si rilegge lo stato per distinguere «codice gia' su un'altra persona» da «persona che ha
   * gia' una credenziale».
   */
  private async traduciUnicita(
    err: unknown,
    tenantId: string,
    utenteId: string,
    credentialsId: string
  ): Promise<unknown> {
    if (!eUnicita(err)) return err
    const altrui = await this.prisma.credenzialeFirmaPersona.count({
      where: { tenantId, credentialsId, stato: 'ATTIVA', NOT: { utenteId } },
    })
    return altrui > 0 ? new CredenzialePersonaInUsoError() : new CredenzialePersonaGiaAttivaError()
  }

  /** Audit nella STESSA transazione della scrittura. Mai il codice fiscale ne' il codice completo. */
  private async audit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string | null,
    action: string,
    meta: { descrizione: string } & Record<string, unknown>
  ): Promise<void> {
    const { descrizione, ...metadata } = meta
    await tx.activityLog.create({
      data: {
        tenantId,
        userId,
        action,
        description: descrizione,
        metadata: metadata as Prisma.InputJsonValue,
      },
    })
  }

  private vista(r: Riga): CredenzialePersonaVista {
    const avvisi: string[] = []
    if (r.stato === 'ATTIVA' && r.sitiAbilitati === 0) {
      avvisi.push('Nessuna unità locale risulta abilitata per questa credenziale.')
    }
    return {
      id: r.id,
      utenteId: r.utenteId,
      nome: r.utente ? `${r.utente.firstName} ${r.utente.lastName}`.trim() : '',
      credentialsIdMascherato: mascheraCredentialsId(r.credentialsId),
      stato: r.stato === 'ATTIVA' ? 'ATTIVA' : 'REVOCATA',
      statoEnte: r.statoEnte,
      sitiAbilitati: r.sitiAbilitati,
      verificataIl: r.verificataIl.toISOString(),
      creataIl: r.creataIl.toISOString(),
      revocataIl: r.revocataIl ? r.revocataIl.toISOString() : null,
      motivoRevoca: r.motivoRevoca,
      sostituisceId: r.sostituisceId,
      avvisi,
    }
  }
}
