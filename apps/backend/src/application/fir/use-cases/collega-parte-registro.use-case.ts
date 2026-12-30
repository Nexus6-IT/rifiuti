/**
 * Collega all'anagrafica una parte di un FIR che ne e' priva (G9 della pila 7).
 *
 * Un FIR importato, o creato con la parte propria senza riga di ruolo, ha `producer_id` /
 * `carrier_id` / `receiver_id` NULL. Questo caso d'uso imposta SOLO quel riferimento: lo snapshot
 * anagrafico del FIR (denominazione, partita IVA, codice fiscale, indirizzo, sede) fa parte del
 * documento firmato e non cambia mai.
 *
 * Regole, verificate sotto lock dal repository (cio' che si legge prima puo' essere gia' vecchio):
 * - FIR assente o di un'altra azienda: 404 (`FirNonTrovatoError`);
 * - bozza ANCORA MODIFICABILE (DRAFT, non legata a RENTRI, senza firme): 409. Si corregge con la
 *   modifica, che rifa lo snapshot dalla riga scelta; due strade per lo stesso scopo darebbero
 *   risultati diversi. Una bozza non modificabile (legata, firmata, in attesa della firma del
 *   produttore) non ha altra strada e il riferimento non e' firmato: si collega;
 * - FIR annullato, in locale o all'ente (`firAnnullato`, la definizione unica del progetto): 409.
 *   E' un documento chiuso, nessun campo si tocca;
 * - parte gia' collegata: 409 (un riferimento esistente non si sovrascrive; per cambiarlo non c'e'
 *   un percorso su un FIR emesso);
 * - riga di anagrafica assente o di un'altra azienda: 404;
 * - identificativi fiscali diversi da quelli dello snapshot: 422.
 *
 * Gli altri stati (emesso, in transito, consegnato, legato a RENTRI) sono ammessi: il riferimento
 * non e' parte di cio' che e' stato firmato o trasmesso, e senza di esso il trasbordo parziale e le
 * letture per anagrafica non funzionano.
 */
import type { Prisma } from '@prisma/client'
import { firAnnullato, STATI_FIR_IN_BOZZA } from '../../../domain/fir/stati-fir'
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common'

export type RuoloParteFir = 'PRODUTTORE' | 'TRASPORTATORE' | 'DESTINATARIO'

export const RUOLI_PARTE_FIR: readonly RuoloParteFir[] = [
  'PRODUTTORE',
  'TRASPORTATORE',
  'DESTINATARIO',
]

/** Identificativi fiscali dello snapshot della parte nel FIR (partita IVA vuota per un privato). */
export interface IdentificativiSnapshot {
  partitaIva: string
  codiceFiscale: string | null
}

/** Riga di anagrafica (ruolo + ditta) proposta o scelta per il collegamento. */
export interface AnagraficaCandidata {
  id: string
  /** Ditta della riga: serve a controllare la coerenza con la sede indicata nel FIR. */
  dittaId: string
  ragioneSociale: string
  partitaIva: string | null
  codiceFiscale: string | null
}

/** Cio' che il repository legge sotto lock e passa alla verifica. */
/** Stato del FIR che decide se il riferimento si puo' impostare. */
export interface StatoFirPerCollegamento {
  /** Valore dell'enum `FIRStatus` del database. */
  statoDb: string
  /** `rentri_stato_formulario` (`Annullato` = annullato all'ente). */
  rentriStatoFormulario: string | null
  /** DRAFT, non legata a RENTRI e senza firme: la modifica e' possibile. */
  bozzaModificabile: boolean
}

export interface LetturaCollegamentoParte extends StatoFirPerCollegamento {
  riferimentoAttuale: string | null
  snapshot: IdentificativiSnapshot
  /** Ditta della sede indicata nel FIR per questa parte (produttore, destinatario), se c'e'. */
  sedeDittaId: string | null
  /** La riga scelta, se esiste nell'azienda del FIR. */
  anagrafica: AnagraficaCandidata | null
}

export interface LetturaCandidati extends StatoFirPerCollegamento {
  riferimentoAttuale: string | null
  snapshot: IdentificativiSnapshot
  sedeDittaId: string | null
  /** Righe del ruolo la cui ditta ha la stessa partita IVA o lo stesso codice fiscale dello snapshot. */
  potenziali: AnagraficaCandidata[]
}

export interface IFirCollegaParteRepository {
  /** @throws FirNonTrovatoError FIR assente o di un'altra azienda */
  leggiCandidati(tenantId: string, firId: string, ruolo: RuoloParteFir): Promise<LetturaCandidati>

  /**
   * In una sola transazione: blocca la riga del FIR, legge, esegue `verifica` (che lancia se una
   * regola e' violata), imposta il riferimento, incrementa la versione e scrive l'audit.
   *
   * @throws FirNonTrovatoError FIR assente o di un'altra azienda
   */
  collegaParte(
    input: {
      tenantId: string
      firId: string
      ruolo: RuoloParteFir
      registroId: string
      userId: string | null
    },
    verifica: (lettura: LetturaCollegamentoParte) => void
  ): Promise<{ versione: number }>

  /** Come `collegaParte`, dentro una transazione gia' aperta (lo script azzera e ricollega in una sola). */
  collegaParteInTx(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string
      firId: string
      ruolo: RuoloParteFir
      registroId: string
      userId: string | null
    },
    verifica: (lettura: LetturaCollegamentoParte) => void
  ): Promise<{ versione: number }>
}

const normalizza = (v: string | null | undefined): string => (v ?? '').trim().toUpperCase()

/**
 * Vero se la riga di anagrafica e' la stessa ditta dello snapshot: almeno un identificativo
 * coincide e nessuno di quelli presenti da entrambe le parti differisce.
 */
export function corrispondeAlloSnapshot(
  snapshot: IdentificativiSnapshot,
  anagrafica: Pick<AnagraficaCandidata, 'partitaIva' | 'codiceFiscale'>
): boolean {
  const coppie: Array<[string, string]> = [
    [normalizza(snapshot.partitaIva), normalizza(anagrafica.partitaIva)],
    [normalizza(snapshot.codiceFiscale), normalizza(anagrafica.codiceFiscale)],
  ]
  const confrontabili = coppie.filter(([a, b]) => a !== '' && b !== '')
  return confrontabili.length > 0 && confrontabili.every(([a, b]) => a === b)
}

/**
 * Corrispondenza piena, per il ricollegamento AUTOMATICO dello script: ogni identificativo presente
 * nello snapshot deve esistere nell'anagrafica ed essere uguale. Una corrispondenza parziale (la
 * stessa partita IVA di un Gruppo IVA con codici fiscali diversi) la decide l'utente dal FIR.
 */
export function corrispondeEsatta(
  snapshot: IdentificativiSnapshot,
  anagrafica: Pick<AnagraficaCandidata, 'partitaIva' | 'codiceFiscale'>
): boolean {
  const coppie: Array<[string, string]> = [
    [normalizza(snapshot.partitaIva), normalizza(anagrafica.partitaIva)],
    [normalizza(snapshot.codiceFiscale), normalizza(anagrafica.codiceFiscale)],
  ]
  const presenti = coppie.filter(([a]) => a !== '')
  return presenti.length > 0 && presenti.every(([a, b]) => a === b)
}

export type MotivoParteNonCollegabile = 'BOZZA' | 'ANNULLATO'

/**
 * Perche' il riferimento NON si imposta da qui, o `null` se si puo'. Annullato = `firAnnullato`
 * (stato locale o stato del formulario all'ente). Bozza = solo quella ancora modificabile.
 */
export function motivoNonCollegabile(l: StatoFirPerCollegamento): MotivoParteNonCollegabile | null {
  if (
    firAnnullato({
      id: '',
      firNumber: null,
      status: l.statoDb,
      rentriStatoFormulario: l.rentriStatoFormulario,
    })
  ) {
    return 'ANNULLATO'
  }
  const inBozza = (STATI_FIR_IN_BOZZA as readonly string[]).includes(l.statoDb)
  if (inBozza && l.bozzaModificabile) return 'BOZZA'
  return null
}

const conflitto = (codice: string, message: string) =>
  new ConflictException({ statusCode: 409, codice, error: codice, message })

function controllaStatoEParte(
  l: StatoFirPerCollegamento & { riferimentoAttuale: string | null }
): void {
  const motivo = motivoNonCollegabile(l)
  if (motivo === 'BOZZA') {
    throw conflitto(
      'FIR_PARTE_BOZZA',
      'Il FIR è una bozza ancora modificabile: aprila in modifica e scegli la parte dall’anagrafica.'
    )
  }
  if (motivo === 'ANNULLATO') {
    throw conflitto('FIR_PARTE_ANNULLATO', 'Il FIR è annullato: non si può più modificare.')
  }
  if (l.riferimentoAttuale) {
    throw conflitto('PARTE_GIA_COLLEGATA', 'La parte è già collegata a un’anagrafica.')
  }
}

/** Le regole sotto lock: stato, parte libera, riga esistente, identificativi e sede coerenti. */
export function verificaCollegamento(l: LetturaCollegamentoParte): void {
  controllaStatoEParte(l)
  if (!l.anagrafica) {
    throw new NotFoundException({
      statusCode: 404,
      codice: 'ANAGRAFICA_NON_TROVATA',
      error: 'ANAGRAFICA_NON_TROVATA',
      message: 'Anagrafica non trovata.',
    })
  }
  // Nessun identificativo nei messaggi: sono dati personali (il codice fiscale di un privato).
  if (!corrispondeAlloSnapshot(l.snapshot, l.anagrafica)) {
    throw new UnprocessableEntityException({
      statusCode: 422,
      codice: 'ANAGRAFICA_NON_CORRISPONDE',
      error: 'ANAGRAFICA_NON_CORRISPONDE',
      message:
        'La partita IVA o il codice fiscale dell’anagrafica non corrispondono a quelli della parte nel FIR.',
    })
  }
  if (l.sedeDittaId && l.sedeDittaId !== l.anagrafica.dittaId) {
    throw new UnprocessableEntityException({
      statusCode: 422,
      codice: 'ANAGRAFICA_SEDE_NON_CORRISPONDE',
      error: 'ANAGRAFICA_SEDE_NON_CORRISPONDE',
      message: 'La sede indicata nel FIR appartiene a un’altra ditta.',
    })
  }
}

export class CollegaParteRegistroUseCase {
  constructor(private readonly repository: IFirCollegaParteRepository) {}

  /** Anagrafiche del ruolo che corrispondono per identificativi fiscali (e sede) alla parte del FIR. */
  async candidati(c: {
    tenantId: string
    firId: string
    ruolo: RuoloParteFir
  }): Promise<AnagraficaCandidata[]> {
    const l = await this.repository.leggiCandidati(c.tenantId, c.firId, c.ruolo)
    controllaStatoEParte(l)
    return l.potenziali.filter(
      p => corrispondeAlloSnapshot(l.snapshot, p) && (!l.sedeDittaId || l.sedeDittaId === p.dittaId)
    )
  }

  async collega(c: {
    tenantId: string
    firId: string
    ruolo: RuoloParteFir
    registroId: string
    /** `null` per le correzioni di sistema (script di manutenzione): l'audit resta senza utente. */
    userId: string | null
  }): Promise<{ versione: number }> {
    return await this.repository.collegaParte(c, verificaCollegamento)
  }

  /** Come `collega`, dentro una transazione gia' aperta dal chiamante. */
  async collegaInTx(
    tx: Prisma.TransactionClient,
    c: {
      tenantId: string
      firId: string
      ruolo: RuoloParteFir
      registroId: string
      userId: string | null
    }
  ): Promise<{ versione: number }> {
    return await this.repository.collegaParteInTx(tx, c, verificaCollegamento)
  }
}
