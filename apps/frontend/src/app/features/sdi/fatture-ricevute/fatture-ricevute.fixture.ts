import {
  EsitoArchiviazioneFile,
  FatturaRicevutaDettaglio,
  FatturaRicevutaRiga,
} from './fatture-ricevute.model'

/** Dati di prova per le spec (non entra nel bundle). */
export function rigaRicevuta(extra: Partial<FatturaRicevutaRiga> = {}): FatturaRicevutaRiga {
  return {
    id: 'f1',
    cedente: 'Fornitore Srl',
    cedenteId: 'IT00000000000',
    tipoDocumento: 'TD01',
    numero: '12',
    data: '2026-12-01',
    totale: '1234.56',
    divisa: 'EUR',
    daProvider: false,
    daCaricamento: true,
    firmato: false,
    nAllegati: 0,
    arrivataIl: '2026-12-02T09:30:00.000Z',
    prova: false,
    ...extra,
  }
}

export function dettaglioRicevuta(
  extra: Partial<FatturaRicevutaDettaglio> = {}
): FatturaRicevutaDettaglio {
  return {
    ...rigaRicevuta(),
    nomeFile: 'fattura.xml',
    caricataDa: null,
    allegati: [],
    ...extra,
  }
}

export function esitoFile(extra: Partial<EsitoArchiviazioneFile> = {}): EsitoArchiviazioneFile {
  return {
    nomeFile: 'a.xml',
    esito: 'ARCHIVIATO',
    motivo: null,
    motivi: [],
    fatture: [
      {
        id: 'f1',
        numero: '12',
        data: '2026-12-01',
        cedente: 'Fornitore Srl',
        tipoDocumento: 'TD01',
        esito: 'NUOVA',
      },
    ],
    ...extra,
  }
}
