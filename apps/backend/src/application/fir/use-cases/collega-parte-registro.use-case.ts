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
 * - FIR in bozza (DRAFT, AWAITING_PRODUCER): 409. La bozza si corregge con la modifica, che
 *   rifa lo snapshot dalla riga scelta; due strade per lo stesso scopo darebbero risultati diversi;
 * - FIR annullato: 409. E' un documento chiuso, nessun campo si tocca;
 * - parte gia' collegata: 409 (un riferimento esistente non si sovrascrive; per cambiarlo non c'e'
 *   un percorso su un FIR emesso);
 * - riga di anagrafica assente o di un'altra azienda: 404;
 * - identificativi fiscali diversi da quelli dello snapshot: 422.
 *
 * Gli altri stati (emesso, in transito, consegnato, legato a RENTRI) sono ammessi: il riferimento
 * non e' parte di cio' che e' stato firmato o trasmesso, e senza di esso il trasbordo parziale e le
 * letture per anagrafica non funzionano.
 */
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
  ragioneSociale: string
  partitaIva: string | null
  codiceFiscale: string | null
}

/** Cio' che il repository legge sotto lock e passa alla verifica. */
export interface LetturaCollegamentoParte {
  /** Valore dell'enum `FIRStatus` del database. */
  statoDb: string
  riferimentoAttuale: string | null
  snapshot: IdentificativiSnapshot
  /** La riga scelta, se esiste nell'azienda del FIR. */
  anagrafica: AnagraficaCandidata | null
}

export interface LetturaCandidati {
  statoDb: string
  riferimentoAttuale: string | null
  snapshot: IdentificativiSnapshot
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

export type MotivoParteNonCollegabile = 'BOZZA' | 'ANNULLATO'

/** Stati del FIR in cui il riferimento NON si imposta da qui (valori dell'enum `FIRStatus`). */
export function motivoNonCollegabile(statoDb: string): MotivoParteNonCollegabile | null {
  if (statoDb === 'DRAFT' || statoDb === 'AWAITING_PRODUCER') return 'BOZZA'
  if (statoDb === 'CANCELLED') return 'ANNULLATO'
  return null
}

const conflitto = (codice: string, message: string) =>
  new ConflictException({ statusCode: 409, codice, message })

function controllaStatoEParte(statoDb: string, riferimentoAttuale: string | null): void {
  const motivo = motivoNonCollegabile(statoDb)
  if (motivo === 'BOZZA') {
    throw conflitto(
      'FIR_PARTE_BOZZA',
      'Il FIR è ancora una bozza: modificalo e scegli la parte dall’anagrafica.'
    )
  }
  if (motivo === 'ANNULLATO') {
    throw conflitto('FIR_PARTE_ANNULLATO', 'Il FIR è annullato: non si può più modificare.')
  }
  if (riferimentoAttuale) {
    throw conflitto('PARTE_GIA_COLLEGATA', 'La parte è già collegata a un’anagrafica.')
  }
}

export class CollegaParteRegistroUseCase {
  constructor(private readonly repository: IFirCollegaParteRepository) {}

  /** Anagrafiche del ruolo che corrispondono per identificativi fiscali alla parte del FIR. */
  async candidati(c: {
    tenantId: string
    firId: string
    ruolo: RuoloParteFir
  }): Promise<AnagraficaCandidata[]> {
    const l = await this.repository.leggiCandidati(c.tenantId, c.firId, c.ruolo)
    controllaStatoEParte(l.statoDb, l.riferimentoAttuale)
    return l.potenziali.filter(p => corrispondeAlloSnapshot(l.snapshot, p))
  }

  async collega(c: {
    tenantId: string
    firId: string
    ruolo: RuoloParteFir
    registroId: string
    /** `null` per le correzioni di sistema (script di manutenzione): l'audit resta senza utente. */
    userId: string | null
  }): Promise<{ versione: number }> {
    return await this.repository.collegaParte(c, l => {
      controllaStatoEParte(l.statoDb, l.riferimentoAttuale)
      if (!l.anagrafica) {
        throw new NotFoundException({
          statusCode: 404,
          codice: 'ANAGRAFICA_NON_TROVATA',
          message: 'Anagrafica non trovata.',
        })
      }
      if (!corrispondeAlloSnapshot(l.snapshot, l.anagrafica)) {
        // Nessun identificativo nel messaggio: sono dati personali (il codice fiscale di un privato).
        throw new UnprocessableEntityException({
          statusCode: 422,
          codice: 'ANAGRAFICA_NON_CORRISPONDE',
          message:
            'La partita IVA o il codice fiscale dell’anagrafica non corrispondono a quelli della parte nel FIR.',
        })
      }
    })
  }
}
