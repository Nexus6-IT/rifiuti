import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'

/**
 * Destinatario corrente dopo un nuovo destinatario (P8), con DUE tenant e archivi separati: ognuno legge il dettaglio
 * dall'ente col proprio tenant e ha il proprio FIR locale; nessun accesso ai dati dell'altro.
 */
describe('RisolviDestinatarioCorrente', () => {
  const CF_ORIG = '01234567890'
  const CF_NUOVO = '99999999999'
  const SITO_NUOVO = 'OP5678DEF000003-CD0003'

  const firDi = (tenantId: string): FIR => {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
      destinatario: { ragioneSociale: 'Originale', partitaIva: CF_ORIG },
    } as any)
    f.emetti('FIR-X', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced('BCDFG000001BC')
    return f
  }

  function resolver(
    tenantCf: string,
    dettaglio: unknown,
    sedi: string[] = []
  ): RisolviDestinatarioCorrente {
    return new RisolviDestinatarioCorrente(
      {
        tenant: {
          findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: tenantCf }),
        },
      } as any,
      {
        leggiFormulario:
          dettaglio instanceof Error
            ? jest.fn().mockRejectedValue(dettaglio)
            : jest.fn().mockResolvedValue(dettaglio),
      },
      {
        listForTenant: jest.fn().mockResolvedValue(sedi.map(numIscrSito => ({ numIscrSito }))),
      } as any,
      new DestinatariSuccessiviInMemoria(),
      { warn: jest.fn() }
    )
  }

  const conSuccessivo = {
    dati_destinazioni_successive: [
      { destinatario: { codice_fiscale: CF_NUOVO }, accettazione: null },
    ],
  }

  it('il successivo e un ALTRO tenant (nessuna riga locale): lui e il destinatario, l originale no', async () => {
    expect(
      await resolver(CF_NUOVO, conSuccessivo).aziendaEDestinatario(firDi('t-nuovo'), 't-nuovo')
    ).toBe(true)
    expect(
      await resolver(CF_ORIG, conSuccessivo).aziendaEDestinatario(firDi('t-orig'), 't-orig')
    ).toBe(false)
  })

  it('conta l ultimo successivo', async () => {
    const due = {
      dati_destinazioni_successive: [
        { destinatario: { codice_fiscale: CF_NUOVO } },
        { destinatario: { codice_fiscale: '55555555555' } },
      ],
    }
    expect(await resolver(CF_NUOVO, due).aziendaEDestinatario(firDi('t'), 't')).toBe(false)
    expect(await resolver('55555555555', due).aziendaEDestinatario(firDi('t'), 't')).toBe(true)
  })

  it('successivo indicato col solo numero di iscrizione: si riconosce dalle unita locali del tenant', async () => {
    const sito = { dati_destinazioni_successive: [{ destinatario: { num_iscr_sito: SITO_NUOVO } }] }
    expect(await resolver(CF_NUOVO, sito, [SITO_NUOVO]).aziendaEDestinatario(firDi('t'), 't')).toBe(
      true
    )
    expect(await resolver(CF_ORIG, sito, []).aziendaEDestinatario(firDi('t'), 't')).toBe(false)
  })

  it('nessun successivo presso l ente: vale il destinatario di partenza', async () => {
    const vuoto = { dati_destinazioni_successive: [] }
    expect(await resolver(CF_ORIG, vuoto).aziendaEDestinatario(firDi('t'), 't')).toBe(true)
    expect(await resolver(CF_NUOVO, vuoto).aziendaEDestinatario(firDi('t'), 't')).toBe(false)
  })

  it('l ente non risponde: si ricade sul dato locale (destinatario di partenza)', async () => {
    expect(await resolver(CF_ORIG, new Error('rete')).aziendaEDestinatario(firDi('t'), 't')).toBe(
      true
    )
    expect(await resolver(CF_NUOVO, new Error('rete')).aziendaEDestinatario(firDi('t'), 't')).toBe(
      false
    )
  })

  it('legge il dettaglio col PROPRIO tenant', async () => {
    const r = resolver(CF_NUOVO, conSuccessivo)
    await r.aziendaEDestinatario(firDi('t-nuovo'), 't-nuovo')
    expect((r as any).rentriApi.leggiFormulario).toHaveBeenCalledWith('t-nuovo', 'BCDFG000001BC')
  })

  it('aziendaEDestinatarioLocale non legge mai l ente', async () => {
    const r = resolver(CF_ORIG, conSuccessivo)
    expect(await r.aziendaEDestinatarioLocale(firDi('t'), 't')).toBe(true) // locale: quello di partenza
    expect((r as any).rentriApi.leggiFormulario).not.toHaveBeenCalled()
  })
})
