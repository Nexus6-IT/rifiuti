import {
  DESTINAZIONI_ACCESSO,
  leggiRelayState,
  percorsoRitornoValido,
  risolviDestinazioneAccesso,
} from './destinazioni-accesso'

const codifica = (percorso: string) =>
  `ritorno.${Buffer.from(percorso, 'utf8').toString('base64url')}`

describe('percorsoRitornoValido (solo percorsi interni, niente open redirect)', () => {
  it.each(['/fir', '/fir/abc-123?tab=2', '/dashboard#sezione', '/a/b/c'])('accetta %p', p => {
    expect(percorsoRitornoValido(p)).toBe(p)
  })

  it.each([
    undefined,
    null,
    42,
    '',
    '/',
    'fir',
    '//evil.example',
    '/\\evil.example',
    '/\\/evil.example',
    'https://evil.example/',
    'javascript:alert(1)',
    '/fir con spazio',
    '/fir\n',
    '/fir\u0000',
    '/fir\u007f',
    '/auth/callback',
    '/login',
    `/${'a'.repeat(300)}`,
  ])('rifiuta %p', p => {
    expect(percorsoRitornoValido(p)).toBeNull()
  })
})

describe('leggiRelayState: ritorno a un percorso interno', () => {
  it('«ritorno.<base64url>» restituisce il percorso, senza destinazione ne nonce', () => {
    expect(leggiRelayState(codifica('/fir?x=1'))).toEqual({
      destinazione: null,
      nonce: null,
      percorsoRitorno: '/fir?x=1',
    })
  })

  it.each([
    codifica('//evil.example'),
    codifica('https://evil.example'),
    codifica('/\\evil.example'),
    codifica('/fir con spazio'),
    'ritorno.',
    'ritorno.!!!',
    `ritorno.${codifica('/fir').slice(8)}.x`,
    'ritorno',
  ])('RelayState %p non produce alcun ritorno', valore => {
    expect(leggiRelayState(valore).percorsoRitorno).toBeNull()
  })

  it('le chiavi di canale restano senza percorso di ritorno', () => {
    expect(leggiRelayState('campo').percorsoRitorno).toBeNull()
  })
})

describe('risolviDestinazioneAccesso (elenco chiuso, niente open redirect)', () => {
  it('«campo» porta a /campo/accesso con refresh di 30 giorni', () => {
    expect(risolviDestinazioneAccesso('campo')).toEqual(DESTINAZIONI_ACCESSO.campo)
    expect(DESTINAZIONI_ACCESSO.campo.percorso).toBe('/campo/accesso')
    expect(DESTINAZIONI_ACCESSO.campo.refreshGiorni).toBe(30)
  })

  it.each([
    undefined,
    null,
    '',
    'ufficio',
    'CAMPO',
    ' campo',
    'campo/../x',
    'https://evil.example/',
    '//evil.example',
    '/campo/',
    'constructor',
    '__proto__',
    'toString',
    ['campo'],
    { campo: true },
    42,
  ])('rifiuta %p', valore => {
    expect(risolviDestinazioneAccesso(valore)).toBeNull()
  })
})

describe('leggiRelayState (chiave + nonce anti login-CSRF)', () => {
  const NONCE = 'AbC_def-1234567890xyz'

  it('«campo.<nonce>» risolve la destinazione e restituisce il nonce', () => {
    expect(leggiRelayState(`campo.${NONCE}`)).toEqual({
      destinazione: DESTINAZIONI_ACCESSO.campo,
      nonce: NONCE,
      percorsoRitorno: null,
    })
    expect(risolviDestinazioneAccesso(`campo.${NONCE}`)).toEqual(DESTINAZIONI_ACCESSO.campo)
  })

  it("«campo» senza nonce resta valido (nonce null): sara l'app a rifiutare", () => {
    expect(leggiRelayState('campo')).toEqual({
      destinazione: DESTINAZIONI_ACCESSO.campo,
      nonce: null,
      percorsoRitorno: null,
    })
  })

  it.each([
    'campo.',
    'campo.corto',
    `campo.${'a'.repeat(33)}`,
    'campo.abc def ghi jkl mno pqr',
    `campo.${NONCE}.x`,
    `campo.${NONCE}\n`,
    `campo.${'a'.repeat(15)}!`,
    `CAMPO.${NONCE}`,
    `__proto__.${NONCE}`,
    `constructor.${NONCE}`,
    `toString.${NONCE}`,
    `.${NONCE}`,
    `https://evil.example/.${NONCE}`,
    [`campo.${NONCE}`],
    undefined,
    null,
    42,
  ])('rifiuta %p', valore => {
    expect(leggiRelayState(valore)).toEqual({
      destinazione: null,
      nonce: null,
      percorsoRitorno: null,
    })
  })
})

describe("leggiRelayState: canale d'ufficio con nonce", () => {
  const NONCE = 'AbC_def-1234567890xyz'

  it('«ufficio.<nonce>» restituisce il nonce, senza destinazione ne percorso', () => {
    expect(leggiRelayState(`ufficio.${NONCE}`)).toEqual({
      destinazione: null,
      nonce: NONCE,
      percorsoRitorno: null,
    })
  })

  it('«ritorno.<base64url>.<nonce>» restituisce percorso e nonce', () => {
    expect(leggiRelayState(`${codifica('/fir?x=1')}.${NONCE}`)).toEqual({
      destinazione: null,
      nonce: NONCE,
      percorsoRitorno: '/fir?x=1',
    })
  })

  it("«ritorno.<base64url>» senza nonce resta valido (nonce null): sara l'app a rifiutare", () => {
    expect(leggiRelayState(codifica('/fir'))).toEqual({
      destinazione: null,
      nonce: null,
      percorsoRitorno: '/fir',
    })
  })

  it('ritorno con percorso non valido ma nonce buono: nonce tenuto, nessun percorso', () => {
    expect(leggiRelayState(`${codifica('//evil.example')}.${NONCE}`)).toEqual({
      destinazione: null,
      nonce: NONCE,
      percorsoRitorno: null,
    })
  })

  it.each([
    'ufficio.',
    'ufficio.corto',
    `ufficio.${'a'.repeat(33)}`,
    `ufficio.${NONCE}.x`,
    `ufficio.${NONCE}\n`,
    `UFFICIO.${NONCE}`,
    `ufficio.abc def ghi jkl mno pqr`,
    `${codifica('/fir')}.corto`,
    `${codifica('/fir')}.${NONCE}.x`,
    `${codifica('/fir')}.${'a'.repeat(33)}`,
  ])('rifiuta %p', valore => {
    expect(leggiRelayState(valore)).toEqual({
      destinazione: null,
      nonce: null,
      percorsoRitorno: null,
    })
  })

  it("«ufficio» senza nonce non e' una destinazione", () => {
    expect(leggiRelayState('ufficio')).toEqual({
      destinazione: null,
      nonce: null,
      percorsoRitorno: null,
    })
  })

  it('«ufficio.<nonce>» non risolve alcuna destinazione di canale', () => {
    expect(risolviDestinazioneAccesso(`ufficio.${NONCE}`)).toBeNull()
  })
})
