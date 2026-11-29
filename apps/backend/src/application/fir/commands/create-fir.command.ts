/**
 * Create FIR Command - CQRS Pattern
 */

import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'
import {
  TipoTratta,
  TipoOperazioneRifiuto,
  ProvenienzaRifiuto,
  OrigineTrasbordoFIR,
} from '../../../domain/fir/aggregates/fir.aggregate'

/** Trasportatore aggiuntivo (tratta intermodale) richiesto alla creazione del FIR. */
export interface TrasportatoreAggiuntivoInput {
  trasportatoreId: string
  tipoTratta: TipoTratta
  ordine: number
}

/**
 * Dati di viaggio noti alla creazione (FIR in viaggio, P2): `rinfusa` e verifica in partenza della
 * quantita', targa dell'automezzo, conducente, rimorchio e percorso. Tutti facoltativi: se completi il
 * formulario nasce su RENTRI con quantita' e trasporto, altrimenti li ricevera' dai dialog.
 */
export interface DatiViaggioInput {
  rinfusa?: boolean
  verificatoInPartenza?: boolean
  targaAutomezzo?: string
  conducenteNome?: string
  conducenteCognome?: string
  targaRimorchio?: string
  percorso?: string
}

export class CreateFIRCommand {
  constructor(
    public readonly produttoreId: string,
    public readonly rifiuto: {
      cerCode: string
      quantita: number
      unitaMisura?: UnitaMisura
      /** Campo 2 FIR: stato fisico del rifiuto. */
      statoFisico?: string
      /** Campo 2 FIR: caratteristiche HP (multi-valore), comma-separated. */
      caratteristichePericolo?: string
      /** Campo 2 FIR: numero di colli. */
      numeroColli?: number
      descrizione?: string
      categoria?: string
      tipoOperazione?: TipoOperazioneRifiuto
      /** Campo 3 FIR: codice operazione R/D specifico (es. "R1", "D13"). */
      codiceOperazione?: string
    },
    public readonly trasportatoreId: string,
    public readonly destinatarioId: string,
    public readonly userId: string,
    public readonly tenantId: string,
    /** Provenienza del rifiuto (URBANO/SPECIALE), richiesta dal contratto RENTRI. */
    public readonly provenienza: ProvenienzaRifiuto,
    /** Modalità di trasporto della tratta principale, richiesta dal contratto RENTRI. */
    public readonly tipoTrattaPrincipale: TipoTratta,
    public readonly trasportatoriAggiuntivi: TrasportatoreAggiuntivoInput[] = [],
    /** Campo 17 FIR: annotazioni libere. */
    public readonly annotazioni?: string,
    /** Sede scelta (F2-10 D9): assente = sede predefinita del ruolo. */
    public readonly produttoreSedeId?: string,
    public readonly destinatarioSedeId?: string,
    /** 4.7: ritiro programmato di origine (campo C9). */
    public readonly ritiroId?: string,
    /** FIR in viaggio P2: dati di quantita' e trasporto noti alla creazione. */
    public readonly datiViaggio?: DatiViaggioInput,
    /** FIR in viaggio P7: il FIR nasce da un trasbordo parziale (legame scritto con la creazione). */
    public readonly trasbordoOrigine?: OrigineTrasbordoFIR
  ) {}
}
