import { FIR, FIRStato } from '../../shared/models/fir.model'
import { ModelloStampaElenco } from '../impostazioni/modelli-stampa/modello-stampa.model'
import {
  badgeContinuita,
  etichettaNumeroVidimato,
  modelloPerStampaCartacea,
  motivoAzioneDigitale,
} from './continuita-fir'

const fir = (o: Partial<FIR> = {}): FIR => ({
  id: 'f1',
  anno: 2026,
  stato: FIRStato.EMESSO,
  produttoreId: 'p',
  trasportatoreId: 't',
  destinatarioId: 'd',
  rifiuto: { cerCode: '150101', quantita: 1, unitaMisura: 'kg' },
  createdAt: '2026-12-09T10:00:00Z',
  ...o,
})

const modello = (o: Partial<ModelloStampaElenco> = {}): ModelloStampaElenco => ({
  id: 'm1',
  nome: 'Modello',
  ambito: 'FIR',
  copie: 4,
  testoIntestazione: null,
  testoPiePagina: null,
  colorePrimario: '#000000',
  coloreSecondario: '#000000',
  predefinito: false,
  versione: 1,
  haLogo: false,
  ...o,
})

describe('badgeContinuita', () => {
  it('nessun badge senza periodo', () => {
    expect(badgeContinuita(fir())).toBeNull()
    expect(badgeContinuita(fir({ continuita: null }))).toBeNull()
  })

  it('con periodo: «Cartaceo, continuità del GG/MM» (ora italiana)', () => {
    const b = badgeContinuita(fir({ continuita: { periodoId: 'p', dal: '2026-12-09T08:30:00Z' } }))
    expect(b?.testo).toBe('Cartaceo, continuità del 09/12')
    expect(b?.descrizione).toContain('09/12/2026')
  })

  it('il giorno e quello italiano anche a cavallo di mezzanotte UTC', () => {
    const b = badgeContinuita(fir({ continuita: { periodoId: 'p', dal: '2026-12-09T23:30:00Z' } }))
    expect(b?.testo).toBe('Cartaceo, continuità del 10/12')
  })

  it('data illeggibile: il badge resta, senza data', () => {
    const b = badgeContinuita(fir({ continuita: { periodoId: 'p', dal: 'non-una-data' } }))
    expect(b?.testo).toBe('Cartaceo, continuità')
  })
})

describe('etichettaNumeroVidimato', () => {
  it('«Cartaceo vidimato n. X» solo se il FIR ha consumato un numero', () => {
    expect(etichettaNumeroVidimato(fir())).toBeNull()
    expect(etichettaNumeroVidimato(fir({ numeroVidimatoConsumato: '  ' }))).toBeNull()
    expect(etichettaNumeroVidimato(fir({ numeroVidimatoConsumato: 'MI-0001-000042' }))).toBe(
      'Cartaceo vidimato n. MI-0001-000042'
    )
  })
})

describe('motivoAzioneDigitale', () => {
  it('fuori continuità e FIR normale: azione libera', () => {
    expect(motivoAzioneDigitale(fir(), false)).toBeNull()
  })

  it('continuità attiva: motivo che dice cosa fare', () => {
    const m = motivoAzioneDigitale(fir(), true)
    expect(m).toMatch(/continuità/i)
    expect(m).toMatch(/cartaceo/i)
  })

  it('FIR nato in continuità: resta bloccato anche a continuità chiusa, e rimanda al riallineamento', () => {
    const m = motivoAzioneDigitale(
      fir({ continuita: { periodoId: 'p', dal: '2026-12-09T08:30:00Z' } }),
      false
    )
    expect(m).toMatch(/09\/12/)
    expect(m).toMatch(/riallineamento/i)
  })

  it('senza FIR (lista del form): vale solo lo stato della continuità', () => {
    expect(motivoAzioneDigitale(null, true)).not.toBeNull()
    expect(motivoAzioneDigitale(null, false)).toBeNull()
  })
})

describe('modelloPerStampaCartacea', () => {
  it('sceglie il modello a 4 copie predefinito', () => {
    const r = modelloPerStampaCartacea([
      modello({ id: 'a', copie: 4 }),
      modello({ id: 'b', copie: 4, predefinito: true }),
      modello({ id: 'c', copie: 1, predefinito: true }),
    ])
    expect(r.modello?.id).toBe('b')
    expect(r.avviso).toBeNull()
  })

  it('senza predefinito a 4 copie prende il primo a 4 copie', () => {
    const r = modelloPerStampaCartacea([
      modello({ id: 'c', copie: 1, predefinito: true }),
      modello({ id: 'a', copie: 4 }),
    ])
    expect(r.modello?.id).toBe('a')
  })

  it('ignora i modelli della distinta dei ritiri', () => {
    const r = modelloPerStampaCartacea([modello({ id: 'd', ambito: 'DISTINTA_RITIRI', copie: 4 })])
    expect(r.modello).toBeNull()
  })

  it('nessun modello a 4 copie: nessun modello e un avviso che dice come crearlo', () => {
    const r = modelloPerStampaCartacea([modello({ copie: 1, predefinito: true })])
    expect(r.modello).toBeNull()
    expect(r.avviso).toMatch(/4 copie/)
    expect(r.avviso).toMatch(/modello di stampa/i)
  })

  it('elenco vuoto: stesso avviso', () => {
    expect(modelloPerStampaCartacea([]).avviso).toMatch(/4 copie/)
  })
})
