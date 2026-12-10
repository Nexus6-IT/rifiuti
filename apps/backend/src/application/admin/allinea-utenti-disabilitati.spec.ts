import {
  allineaUtentiDisabilitati,
  leggiArgomenti,
  type PortaKeycloak,
  type PortaUtentiDb,
} from './allinea-utenti-disabilitati'

function db(utenti: { id: string; keycloakId: string }[]) {
  const segnati: string[] = []
  const porta: PortaUtentiDb = {
    utentiAbilitati: async (dopoId, quanti) =>
      utenti.filter(u => dopoId === null || u.id > dopoId).slice(0, quanti),
    segnaDisabilitato: async id => {
      segnati.push(id)
      return 1
    },
  }
  return { porta, segnati }
}

const utenti = [
  { id: 'u1', keycloakId: 'k1' },
  { id: 'u2', keycloakId: 'k2' },
  { id: 'u3', keycloakId: 'k3' },
  { id: 'u4', keycloakId: 'k4' },
]
const keycloak: PortaKeycloak = {
  isUserEnabled: async k => (k === 'k1' ? true : k === 'k2' ? false : k === 'k3' ? null : true),
}

describe('allineaUtentiDisabilitati', () => {
  it('--verifica (default): conta e non scrive nulla', async () => {
    const { porta, segnati } = db(utenti)
    const r = await allineaUtentiDisabilitati({ db: porta, keycloak, applica: false })
    expect(r).toMatchObject({
      esaminati: 4,
      abilitatiSuKeycloak: 2,
      daAllineare: 1,
      assentiSuKeycloak: 1,
      aggiornati: 0,
      errori: 0,
      idDaAllineare: ['u2'],
      idAssenti: ['u3'],
    })
    expect(segnati).toEqual([])
  })

  it('--applica: valorizza solo i disabilitati su Keycloak', async () => {
    const { porta, segnati } = db(utenti)
    const r = await allineaUtentiDisabilitati({ db: porta, keycloak, applica: true })
    expect(segnati).toEqual(['u2'])
    expect(r.aggiornati).toBe(1)
  })

  it('un errore di Keycloak su un utente non ferma gli altri e non lascia tracce nel rapporto', async () => {
    const { porta } = db(utenti)
    const k: PortaKeycloak = {
      isUserEnabled: async id => {
        if (id === 'k1') throw new Error('mario.rossi@esempio.it non raggiungibile')
        return true
      },
    }
    const r = await allineaUtentiDisabilitati({ db: porta, keycloak: k, applica: true })
    expect(r.errori).toBe(1)
    expect(r.esaminati).toBe(4)
    expect(JSON.stringify(r)).not.toContain('mario')
  })

  it('il rapporto non contiene dati personali: solo conteggi e id', async () => {
    const { porta } = db(utenti)
    const r = await allineaUtentiDisabilitati({ db: porta, keycloak, applica: false })
    expect(Object.keys(r).sort()).toEqual(
      [
        'abilitatiSuKeycloak',
        'aggiornati',
        'assentiSuKeycloak',
        'daAllineare',
        'errori',
        'esaminati',
        'idAssenti',
        'idDaAllineare',
      ].sort()
    )
  })
})

describe('leggiArgomenti', () => {
  it('default: verifica (nessuna scrittura)', () => {
    expect(leggiArgomenti([])).toEqual({ applica: false, rapporto: undefined })
    expect(leggiArgomenti(['--verifica', '--rapporto=r.json'])).toEqual({
      applica: false,
      rapporto: 'r.json',
    })
  })
  it('--applica scrive', () => {
    expect(leggiArgomenti(['--applica']).applica).toBe(true)
  })
  it('--verifica e --applica insieme (in qualunque ordine): errore', () => {
    expect(() => leggiArgomenti(['--verifica', '--applica'])).toThrow(/si escludono/)
    expect(() => leggiArgomenti(['--applica', '--verifica'])).toThrow(/si escludono/)
  })
  it('argomento sconosciuto: errore', () => {
    expect(() => leggiArgomenti(['--boh'])).toThrow(/non riconosciuto/)
  })
})
