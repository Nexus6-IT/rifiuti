import { RisolviNumeroVidimatoPerEmissione } from './risolvi-numero-vidimato-per-emissione'
import { NumeroVidimatoNonOttenibileInContinuitaError } from '../continuita/continuita-errori'
import { SedePrincipaleNonAttivaError } from './sede-principale-non-attiva'

const fir = (bloccato = false) => ({ bloccatoInvio: bloccato }) as any

function costruisci(
  opts: {
    moduli?: string[]
    modalita?: string
    certificato?: boolean
    sede?: Record<string, unknown> | null
    continuita?: { perTenant: jest.Mock }
  } = {}
) {
  const moduli = { moduliAttivi: jest.fn().mockResolvedValue(opts.moduli ?? ['rentri']) }
  const modalita = {
    getForTenant: jest.fn().mockResolvedValue({
      modalitaLegame: opts.modalita ?? 'AUTOMATICA',
      certificatoConfigurato: opts.certificato ?? true,
    }),
  }
  const sede = opts.sede === undefined ? { numIscrSito: 'SITO-1' } : opts.sede
  const unita = { getPrincipale: jest.fn().mockResolvedValue(sede) }
  return new RisolviNumeroVidimatoPerEmissione(
    moduli as any,
    modalita as any,
    unita as any,
    opts.continuita as any
  )
}

describe('RisolviNumeroVidimatoPerEmissione', () => {
  it('AUTOMATICA con certificato: sede principale, senza blocco se non configurato', async () => {
    expect(await costruisci().perEmissione(fir(), 't1')).toEqual({ numIscrSito: 'SITO-1' })
  })

  it('IBRIDA: usa il blocco predefinito della sede', async () => {
    const r = await costruisci({
      modalita: 'IBRIDA',
      sede: { numIscrSito: 'SITO-1', codiceBloccoPredefinito: 'BLK-7' },
    }).perEmissione(fir(), 't1')
    expect(r).toEqual({ numIscrSito: 'SITO-1', codiceBlocco: 'BLK-7' })
  })

  it.each([
    ['modulo rentri non attivo', { moduli: ['fatturazione'] }],
    ['certificato mancante', { certificato: false }],
    ['nessuna sede principale', { sede: null }],
  ])('%s: nessun consumo di scorta', async (_nome, opts) => {
    expect(await costruisci(opts).perEmissione(fir(), 't1')).toBeNull()
  })

  describe('MANUALE (FIR cartaceo vidimato, K2)', () => {
    it('consumo NON obbligatorio dalla sede principale e dal blocco predefinito', async () => {
      const r = await costruisci({
        modalita: 'MANUALE',
        sede: { numIscrSito: 'SITO-1', codiceBloccoPredefinito: 'BLK-7' },
      }).perEmissione(fir(), 't1')
      expect(r).toEqual({ numIscrSito: 'SITO-1', codiceBlocco: 'BLK-7', obbligatorio: false })
    })

    it('anche senza certificato: il cartaceo non ne ha bisogno', async () => {
      const r = await costruisci({ modalita: 'MANUALE', certificato: false }).perEmissione(
        fir(),
        't1'
      )
      expect(r).toEqual({ numIscrSito: 'SITO-1', obbligatorio: false })
    })

    it.each([
      ['modulo rentri non attivo', { moduli: ['fatturazione'] }],
      ['nessuna sede principale', { sede: null }],
    ])('%s: nessun consumo', async (_nome, opts) => {
      expect(
        await costruisci({ modalita: 'MANUALE', ...opts }).perEmissione(fir(), 't1')
      ).toBeNull()
    })

    it('FIR importato (bloccato all invio): nessun consumo', async () => {
      expect(await costruisci({ modalita: 'MANUALE' }).perEmissione(fir(true), 't1')).toBeNull()
    })

    it('AUTOMATICA e IBRIDA non portano il campo obbligatorio (comportamento invariato)', async () => {
      for (const modalita of ['AUTOMATICA', 'IBRIDA']) {
        const r = await costruisci({ modalita }).perEmissione(fir(), 't1')
        expect(r).not.toHaveProperty('obbligatorio')
      }
    })
  })

  it('FIR importato (bloccato all invio): nessun consumo, senza nemmeno leggere la configurazione', async () => {
    const moduli = { moduliAttivi: jest.fn() }
    const r = new RisolviNumeroVidimatoPerEmissione(moduli as any, {} as any, {} as any)
    expect(await r.perEmissione(fir(true), 't1')).toBeNull()
    expect(moduli.moduliAttivi).not.toHaveBeenCalled()
  })

  describe('perTenant (avviso preventivo: l emissione consumera la scorta?)', () => {
    it('stesse condizioni di perEmissione, senza un FIR', async () => {
      expect(await costruisci().perTenant('t1')).toEqual({ numIscrSito: 'SITO-1' })
    })

    it.each([
      ['modulo rentri non attivo', { moduli: ['fatturazione'] }],
      [
        'modalita MANUALE (consumo non obbligatorio: nessun blocco da promettere)',
        { modalita: 'MANUALE' },
      ],
      ['certificato mancante', { certificato: false }],
      ['nessuna sede principale', { sede: null }],
    ])('%s: null', async (_nome, opts) => {
      expect(await costruisci(opts).perTenant('t1')).toBeNull()
    })
  })

  describe('continuita (K6): periodo aperto per l azienda', () => {
    const inContinuita = () => ({
      perTenant: jest.fn().mockResolvedValue({ id: 'periodo-1' }),
    })
    const fuoriContinuita = () => ({ perTenant: jest.fn().mockResolvedValue(null) })

    it('MANUALE: il consumo diventa obbligatorio e porta il periodo', async () => {
      const r = await costruisci({ modalita: 'MANUALE', continuita: inContinuita() }).perEmissione(
        fir(),
        't1'
      )
      expect(r).toEqual({
        numIscrSito: 'SITO-1',
        obbligatorio: true,
        continuitaPeriodoId: 'periodo-1',
      })
    })

    it('AUTOMATICA e IBRIDA: obbligatorio (come sempre) e con il periodo; il blocco predefinito resta', async () => {
      for (const modalita of ['AUTOMATICA', 'IBRIDA']) {
        const r = await costruisci({
          modalita,
          sede: { numIscrSito: 'SITO-1', codiceBloccoPredefinito: 'BLK-7' },
          continuita: inContinuita(),
        }).perEmissione(fir(), 't1')
        expect(r).toEqual({
          numIscrSito: 'SITO-1',
          codiceBlocco: 'BLK-7',
          obbligatorio: true,
          continuitaPeriodoId: 'periodo-1',
        })
      }
    })

    it('perTenant (avviso preventivo): in MANUALE ora promette il blocco, perche in continuita la scorta vuota blocca', async () => {
      const r = await costruisci({ modalita: 'MANUALE', continuita: inContinuita() }).perTenant(
        't1'
      )
      expect(r).toMatchObject({ obbligatorio: true, continuitaPeriodoId: 'periodo-1' })
    })

    it('azienda senza periodo aperto: identico a prima (nessun campo nuovo)', async () => {
      const manuale = await costruisci({
        modalita: 'MANUALE',
        continuita: fuoriContinuita(),
      }).perEmissione(fir(), 't1')
      expect(manuale).toEqual({ numIscrSito: 'SITO-1', obbligatorio: false })
      const auto = await costruisci({ continuita: fuoriContinuita() }).perEmissione(fir(), 't1')
      expect(auto).toEqual({ numIscrSito: 'SITO-1' })
    })

    it('senza il servizio di continuita (contesti vecchi) nulla cambia', async () => {
      expect(await costruisci().perEmissione(fir(), 't1')).toEqual({ numIscrSito: 'SITO-1' })
    })

    it('modulo rentri non attivo: nessun consumo nemmeno in continuita', async () => {
      expect(
        await costruisci({ moduli: ['fatturazione'], continuita: inContinuita() }).perEmissione(
          fir(),
          't1'
        )
      ).toBeNull()
    })

    it('I3: AUTOMATICA/IBRIDA senza certificato in continuita: consumo obbligatorio dalla scorta, il certificato non serve', async () => {
      for (const modalita of ['AUTOMATICA', 'IBRIDA']) {
        const r = await costruisci({
          modalita,
          certificato: false,
          continuita: inContinuita(),
        }).perEmissione(fir(), 't1')
        expect(r).toEqual({
          numIscrSito: 'SITO-1',
          obbligatorio: true,
          continuitaPeriodoId: 'periodo-1',
        })
      }
    })

    it('I3: senza sede principale in continuita l emissione non puo nascere: errore chiaro, mai null', async () => {
      const e = await costruisci({ sede: null, continuita: inContinuita() })
        .perEmissione(fir(), 't1')
        .catch((x: unknown) => x)
      expect(e).toBeInstanceOf(NumeroVidimatoNonOttenibileInContinuitaError)
      expect((e as Error).message).toMatch(/sede principale/i)
    })

    it('I3: l avviso preventivo (perTenant) senza sede in continuita non lancia: null', async () => {
      expect(
        await costruisci({ sede: null, continuita: inContinuita() }).perTenant('t1')
      ).toBeNull()
    })

    it('continuitaCambiata() invalida la cache dell azienda', () => {
      const c = { perTenant: jest.fn(), invalida: jest.fn() }
      costruisci({ continuita: c as never }).continuitaCambiata('t1')
      expect(c.invalida).toHaveBeenCalledWith('t1')
    })

    it('FIR importato: nessun consumo, senza leggere la continuita', async () => {
      const continuita = inContinuita()
      expect(await costruisci({ continuita }).perEmissione(fir(true), 't1')).toBeNull()
      expect(continuita.perTenant).not.toHaveBeenCalled()
    })

    it('se la lettura della continuita fallisce l errore si propaga (mai un consumo facoltativo per sbaglio)', async () => {
      const continuita = { perTenant: jest.fn().mockRejectedValue(new Error('db giu')) }
      await expect(
        costruisci({ modalita: 'MANUALE', continuita }).perEmissione(fir(), 't1')
      ).rejects.toThrow('db giu')
    })
  })

  describe('sede principale non attiva: nessuna nuova emissione', () => {
    const chiusa = (statoEnte: string | null = null) => ({
      numIscrSito: 'SITO-1',
      attiva: false,
      statoEnte,
    })

    it.each([
      ['AUTOMATICA', {}],
      ['AUTOMATICA senza certificato', { certificato: false }],
      ['IBRIDA', { modalita: 'IBRIDA' }],
      ['MANUALE', { modalita: 'MANUALE' }],
      [
        'in continuità',
        { continuita: { perTenant: jest.fn().mockResolvedValue({ id: 'periodo-1' }) } },
      ],
    ])('%s: errore, mai un FIR senza numero', async (_nome, opts) => {
      const risolvi = costruisci({ ...opts, sede: chiusa() })

      await expect(risolvi.perEmissione(fir(), 't1')).rejects.toBeInstanceOf(
        SedePrincipaleNonAttivaError
      )
      await expect(risolvi.perTenant('t1')).rejects.toBeInstanceOf(SedePrincipaleNonAttivaError)
    })

    it.each([
      [null, 'è cessata'],
      ['Chiuso', 'è cessata'],
      ['Eliminato', 'è cessata'],
      ['Sospeso', 'è sospesa presso RENTRI'],
      ['DaConfermare', 'è da confermare presso RENTRI'],
      ['NonIndicato', 'non è attiva'],
    ])('stato %s: il messaggio dice «%s» e dove cambiarla', async (stato, atteso) => {
      const errore = await costruisci({ sede: chiusa(stato) })
        .perEmissione(fir(), 't1')
        .catch((e: Error) => e)

      expect((errore as Error).message).toContain(`La sede principale ${atteso}: scegline un'altra`)
      expect((errore as Error).message).toContain('Sedi RENTRI')
      if (stato === 'Sospeso' || stato === 'DaConfermare') {
        expect((errore as Error).message).not.toContain('cessata')
      }
    })

    it('senza il modulo rentri non blocca nulla', async () => {
      const risolvi = costruisci({ moduli: ['fir'], sede: chiusa() })

      expect(await risolvi.perEmissione(fir(), 't1')).toBeNull()
    })
  })
})
