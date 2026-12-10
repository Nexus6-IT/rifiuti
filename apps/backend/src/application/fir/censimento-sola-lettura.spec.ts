/**
 * Censimento in sola lettura (H7, pila 9): riepilogo senza identificativi e argomenti della CLI.
 * La garanzia di sola lettura sul database e' provata in `censimento-sola-lettura.postgres.spec.ts`.
 */
import { Rapporto, leggiArgomenti } from './correggi-riferimenti-parti'
import { riepilogoSenzaId, urlSolaLettura } from './censimento-sola-lettura'

const ID_AZIENDA_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const ID_AZIENDA_B = 'bbbbbbbb-0000-4000-8000-000000000002'
const ID_FIR = 'ffffffff-0000-4000-8000-000000000003'
const ID_CANDIDATA = 'cccccccc-0000-4000-8000-000000000004'

function rapporto(): Rapporto {
  const base = { firId: ID_FIR, riferimentoPrecedente: ID_AZIENDA_A }
  return {
    applicato: false,
    firsTotali: 40,
    aziende: 5,
    sporche: 3,
    errori: 0,
    riepilogo: { DA_AZZERARE_E_RICOLLEGARE: 2, SALTATO_ANNULLATO: 1 },
    righe: [
      {
        ...base,
        tenantId: ID_AZIENDA_A,
        ruolo: 'PRODUTTORE',
        riferimentoE: 'tenant_id',
        esito: 'DA_AZZERARE_E_RICOLLEGARE',
        candidataId: ID_CANDIDATA,
        candidate: 1,
      },
      {
        ...base,
        tenantId: ID_AZIENDA_A,
        ruolo: 'DESTINATARIO',
        riferimentoE: 'users.id',
        esito: 'DA_AZZERARE_E_RICOLLEGARE',
        candidataId: ID_CANDIDATA,
        candidate: 1,
      },
      {
        ...base,
        tenantId: ID_AZIENDA_B,
        ruolo: 'PRODUTTORE',
        riferimentoE: 'tenant_id',
        esito: 'SALTATO_ANNULLATO',
        candidataId: null,
        candidate: 0,
      },
    ],
  }
}

describe('riepilogoSenzaId', () => {
  it('conta per ruolo, esito e azienda e non contiene nessun identificativo', () => {
    const r = riepilogoSenzaId(rapporto())
    expect(r).toEqual({
      applicato: false,
      firsTotali: 40,
      aziende: 5,
      aziendeConSporche: 2,
      sporche: 3,
      errori: 0,
      perRuolo: { PRODUTTORE: 2, DESTINATARIO: 1 },
      perEsito: { DA_AZZERARE_E_RICOLLEGARE: 2, SALTATO_ANNULLATO: 1 },
      perRuoloEsito: {
        'PRODUTTORE:DA_AZZERARE_E_RICOLLEGARE': 1,
        'DESTINATARIO:DA_AZZERARE_E_RICOLLEGARE': 1,
        'PRODUTTORE:SALTATO_ANNULLATO': 1,
      },
    })
    const testo = JSON.stringify(r)
    for (const id of [ID_AZIENDA_A, ID_AZIENDA_B, ID_FIR, ID_CANDIDATA]) {
      expect(testo).not.toContain(id)
    }
  })

  it('con zero righe sporche restituisce conteggi a zero', () => {
    const r = riepilogoSenzaId({
      applicato: false,
      firsTotali: 3,
      aziende: 1,
      sporche: 0,
      errori: 0,
      righe: [],
      riepilogo: {},
    })
    expect(r.aziendeConSporche).toBe(0)
    expect(r.perRuolo).toEqual({})
  })
})

describe('argomenti con --riepilogo', () => {
  it('--riepilogo e un interruttore della sola verifica', () => {
    expect(leggiArgomenti(['--verifica', '--riepilogo'])).toEqual({
      applica: false,
      riepilogo: true,
      rapporto: null,
      backup: null,
    })
    expect(leggiArgomenti([]).riepilogo).toBe(false)
  })

  it('--riepilogo con --applica e rifiutato', () => {
    expect(() => leggiArgomenti(['--applica', '--backup=/b.csv', '--riepilogo'])).toThrow(
      /--riepilogo/
    )
  })
})

describe('urlSolaLettura', () => {
  it('aggiunge default_transaction_read_only=on senza perdere gli altri parametri e non muta la password', () => {
    const url = urlSolaLettura(
      'postgresql://wasteflow_sistema:p%40ss@db:5432/wf?schema=public&connect_timeout=30'
    )
    const u = new URL(url)
    expect(u.searchParams.get('options')).toBe('-c default_transaction_read_only=on')
    expect(u.searchParams.get('schema')).toBe('public')
    expect(u.searchParams.get('connect_timeout')).toBe('30')
    expect(decodeURIComponent(u.password)).toBe('p@ss')
  })

  it('sostituisce un `options` gia presente invece di accodarlo', () => {
    const u = new URL(urlSolaLettura('postgresql://u:p@db/wf?options=-c%20statement_timeout%3D1'))
    expect(u.searchParams.getAll('options')).toEqual([
      '-c statement_timeout=1 -c default_transaction_read_only=on',
    ])
  })
})
