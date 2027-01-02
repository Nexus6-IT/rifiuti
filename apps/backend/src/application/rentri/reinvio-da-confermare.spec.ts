import {
  RentriApiError,
  RispostaRentriInattesaError,
} from '../../infrastructure/rentri/rentri-http-resilienza'
import { segnaRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import {
  classificaTransazione,
  confermaValida,
  dataOraItaliana,
  eRifiutoCerto,
  esaminaTransazione,
  esigiConferma,
  quandoSiPotraDecidere,
  improntaPressoEnte,
  invioAperto,
  tentativiSenzaEsito,
  oraDiRiprova,
} from './reinvio-da-confermare'
import { EventoFirRentri } from './eventi-fir-rentri.port'

const riga = (id: string, esito: EventoFirRentri['esito'], extra: Partial<EventoFirRentri> = {}) =>
  ({ id, esito, operazione: 'X', dettaglioEnte: null, ...extra }) as EventoFirRentri

describe('reinvio da confermare', () => {
  const id = (payload: unknown) => (payload as string) ?? null
  const r = (
    i: string,
    esito: EventoFirRentri['esito'],
    payload: string,
    dopo?: string,
    operazione = 'X'
  ) =>
    riga(i, esito, {
      payload: payload as never,
      operazione,
      dettaglioEnte: dopo ? `nuovo invio confermato dopo il tentativo ${dopo}. x` : null,
    })
  const aperti = (...storico: EventoFirRentri[]) =>
    tentativiSenzaEsito(storico, 'X', id).map(x => x.id)

  it('un tentativo sostituito da altri dati resta senza esito', () => {
    expect(aperti(r('b', 'ACCETTATA', 'B', 'a'), r('a', 'INCERTA', 'A'))).toEqual(['a'])
    expect(aperti(r('b', 'INCERTA', 'B', 'a'), r('a', 'INCERTA', 'A'))).toEqual(['b', 'a'])
  })

  it('un esito certo con la stessa identita chiude', () => {
    expect(aperti(r('b', 'ACCETTATA', 'A'), r('a', 'INCERTA', 'A'))).toEqual([])
    expect(aperti(r('b', 'RIFIUTATA', 'A'), r('a', 'INCERTA', 'A'))).toEqual([])
  })

  it('un reinvio confermato e rifiutato lascia aperto quello che sostituiva', () => {
    const storico = [
      r('c', 'RIFIUTATA', 'A', 'b'),
      r('b2', 'INCERTA', 'A', 'b'),
      r('b', 'INCERTA', 'A'),
    ]
    expect(aperti(r('c', 'RIFIUTATA', 'A', 'b'), r('i', 'INVIATA', 'A', 'b'), storico[2])).toEqual([
      'b',
    ])
  })

  it('dopo un Reset o un RollbackFirma accettati non c e piu nulla', () => {
    for (const operazione of ['Reset', 'RollbackFirma']) {
      expect(
        aperti(r('z', 'ACCETTATA', 'z', undefined, operazione), r('a', 'INCERTA', 'A'))
      ).toEqual([])
    }
  })

  const aperta = riga('a', 'INCERTA', { transazioneId: 'tr', createdAt: new Date() })
  const esamina = (errore: unknown) =>
    esaminaTransazione(
      [aperta],
      aperta,
      async () => {
        throw errore
      },
      async () => undefined
    )

  it.each([400, 401, 403, 410])(
    'lettura della transazione con %d definitivo: si passa al dettaglio',
    async status => {
      await expect(
        esamina(new RentriApiError(status, undefined, undefined, false))
      ).resolves.toEqual({ pendente: aperta, ancoraInElaborazione: false })
    }
  )

  // L'errore che il client solleva davvero per un 303 senza `Location`: ha lo status, non `retryable`.
  it('303 senza Location: si passa al dettaglio', async () => {
    await expect(
      esamina(new RispostaRentriInattesaError('/status', 303, undefined, undefined))
    ).resolves.toEqual({ pendente: aperta, ancoraInElaborazione: false })
  })

  it.each([
    ['503', new RentriApiError(503, undefined, undefined, true)],
    ['423', new RentriApiError(423, undefined, undefined, true)],
    ['429', new RentriApiError(429, undefined, undefined, true)],
    ['408', new RentriApiError(408, undefined, undefined, false)],
    ['rete', new Error('ECONNRESET')],
  ])('lettura della transazione con errore transitorio %s: si propaga', async (_n, errore) => {
    await expect(esamina(errore)).rejects.toBe(errore)
  })

  it.each([400, 401, 403, 404, 413, 415, 422, 423, 429])('status %d = rifiuto certo', status => {
    expect(eRifiutoCerto(new RentriApiError(status, undefined, undefined, status >= 423))).toBe(
      true
    )
  })

  it.each([408, 409, 500, 502, 503])('status %d resta incerto', status => {
    expect(eRifiutoCerto(new RentriApiError(status, undefined, undefined, false))).toBe(false)
  })

  it("un errore senza status e' certo solo se la richiesta non e' partita", () => {
    expect(eRifiutoCerto(new Error('timeout'))).toBe(false)
    expect(eRifiutoCerto(segnaRichiestaNonPartita(new Error('certificato')))).toBe(true)
  })

  const pronta = (errore: boolean) => ({
    stato: 'COMPLETATA' as const,
    esito: { errore, validazione: [] as unknown[] },
  })
  const ORE_24 = 24 * 3600_000

  it('stati della transazione', () => {
    const partenza = new Date()
    expect(classificaTransazione({ stato: 'IN_ELABORAZIONE' }, partenza)).toBe('IN_ELABORAZIONE')
    expect(classificaTransazione({ stato: 'NON_TROVATA' }, partenza)).toBe('DA_VERIFICARE')
    expect(classificaTransazione(pronta(false), partenza)).toBe('DA_VERIFICARE')
    expect(classificaTransazione(pronta(true), partenza)).toBe('RIFIUTATA')
  })

  it("in elaborazione blocca per 24 ore dall'invio, poi si chiede", () => {
    const ora = Date.now()
    const stato = { stato: 'IN_ELABORAZIONE' } as const
    expect(classificaTransazione(stato, new Date(ora - ORE_24 + 60_000))).toBe('IN_ELABORAZIONE')
    expect(classificaTransazione(stato, new Date(ora - ORE_24))).toBe('ANCORA_IN_ELABORAZIONE')
  })

  it("la conferma vale solo per quel tentativo e per quell'elenco", () => {
    const impronta = improntaPressoEnte(['b', 'a'])
    expect(impronta).toMatch(/^[0-9a-f]{64}$/)
    expect(improntaPressoEnte(['a', 'b'])).toBe(impronta)
    const conferma = { tentativo: 't1', pressoEnte: impronta }
    expect(confermaValida(conferma, 't1', impronta)).toBe(true)
    expect(confermaValida(conferma, 't2', impronta)).toBe(false)
    expect(confermaValida(conferma, 't1', improntaPressoEnte(['a']))).toBe(false)
    expect(confermaValida(undefined, 't1', impronta)).toBe(false)
  })

  it('date e ora di riprova sono italiane, arrotondate al minuto successivo', () => {
    expect(dataOraItaliana('2026-11-18T10:00:00.000Z')).toBe('18/11/2026 11:00')
    expect(oraDiRiprova(new Date('2026-07-01T10:00:00.000Z'), 16 * 60_000 + 1)).toBe('12:17')
  })

  it('invio aperto: l ultimo INVIATA o INCERTA; un esito chiuso lo azzera', () => {
    expect(invioAperto([riga('a', 'INCERTA')], 'X')?.id).toBe('a')
    expect(invioAperto([riga('b', 'RIFIUTATA'), riga('a', 'INCERTA')], 'X')).toBeNull()
  })

  it('un nuovo invio confermato e poi rifiutato NON nasconde il tentativo rimasto senza esito', () => {
    const rifiutata = riga('b', 'RIFIUTATA', {
      dettaglioEnte: 'nuovo invio confermato dopo il tentativo a. 429',
    })
    expect(invioAperto([rifiutata, riga('a', 'INCERTA')], 'X')?.id).toBe('a')
  })
  describe('ora mostrata nella domanda e nell attesa', () => {
    const alle = (ora: string) => new Date(`2026-11-18T${ora}:00.000Z`)
    const invio = (
      i: string,
      esito: EventoFirRentri['esito'],
      ora: string,
      payload: unknown = { n: 1 }
    ) => riga(i, esito, { createdAt: alle(ora), payload: payload as never })
    const messaggio = (storico: EventoFirRentri[], tentativo: EventoFirRentri): string => {
      try {
        esigiConferma({
          rule: 'R',
          cosa: 'x',
          oraPressoEnte: 'y',
          tentativo,
          storico,
          voci: [],
          conferma: undefined,
        })
      } catch (e) {
        return (e as { metadata: { details: string } }).metadata.details
      }
      throw new Error('attesa la domanda')
    }

    it('la domanda dice l ora della INVIATA di quel tentativo, non di quando l esito e mancato', () => {
      const incerta = invio('b', 'INCERTA', '10:16')
      const storico = [incerta, invio('a', 'INVIATA', '10:00'), invio('z', 'INVIATA', '08:00')]
      expect(messaggio(storico, incerta)).toContain('Il 18/11/2026 11:00 è stato inviato')
    })

    it('senza la sua INVIATA resta l ora della riga, non quella di un invio di altri dati', () => {
      const incerta = invio('b', 'INCERTA', '10:16')
      const storico = [incerta, invio('a', 'INVIATA', '08:00', { n: 2 })]
      expect(messaggio(storico, incerta)).toContain('Il 18/11/2026 11:16 è stato inviato')
    })

    it('transazione in elaborazione del tentativo sostituito: si dice chi e, con la sua data', async () => {
      const vecchio = riga('a', 'INCERTA', { transazioneId: 'tr-a', createdAt: new Date() })
      const nuovo = riga('b', 'INCERTA', {
        transazioneId: 'tr-b',
        createdAt: new Date(),
        dettaglioEnte: 'nuovo invio confermato dopo il tentativo a. x',
      })
      const esame = await esaminaTransazione(
        [nuovo, vecchio],
        nuovo,
        async t =>
          t === 'tr-b'
            ? { stato: 'COMPLETATA', esito: { errore: true, validazione: [] } as never }
            : { stato: 'IN_ELABORAZIONE' },
        async () => undefined
      )
      expect(esame).toEqual({ inElaborazione: vecchio })
      expect(quandoSiPotraDecidere(invio('a', 'INCERTA', '10:00'))).toContain('19/11/2026 11:00')
    })
  })
})
