import { iconaNotifica, percorsoInternoNotifica } from './percorso-notifica'

describe('percorsoInternoNotifica', () => {
  it('accetta un percorso interno con query', () => {
    expect(percorsoInternoNotifica('/rentri/copie-cartacee?scheda=da-gestire')).toBe(
      '/rentri/copie-cartacee?scheda=da-gestire'
    )
    expect(percorsoInternoNotifica('/conservazione/pacchetti/p1')).toBe(
      '/conservazione/pacchetti/p1'
    )
  })

  it('rifiuta indirizzi esterni e forme ambigue', () => {
    for (const u of [
      'https://altro.example/x',
      'http://altro.example',
      '//altro.example/x',
      '/\\altro.example/x',
      '\\\\altro.example',
      'javascript:alert(1)',
      ' /spazio',
      '/a\nb',
      'rentri/relativo',
      '',
    ]) {
      expect(percorsoInternoNotifica(u)).withContext(JSON.stringify(u)).toBeNull()
    }
  })

  it('rifiuta null e undefined', () => {
    expect(percorsoInternoNotifica(undefined)).toBeNull()
    expect(percorsoInternoNotifica(null)).toBeNull()
  })
})

describe('iconaNotifica', () => {
  it('usa l icona del tipo', () => {
    expect(iconaNotifica('COPIE_RENTRI_DA_GESTIRE')).toBe('pi pi-copy')
    expect(iconaNotifica('CONSERVAZIONE_IN_SCADENZA')).toBe('pi pi-clock')
  })

  it('ripiega sulla gravità e poi sul campanello', () => {
    expect(iconaNotifica('TIPO_NUOVO', 'ERROR')).toBe('pi pi-times-circle')
    expect(iconaNotifica('TIPO_NUOVO')).toBe('pi pi-bell')
  })
})
