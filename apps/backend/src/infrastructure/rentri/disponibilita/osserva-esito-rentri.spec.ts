import {
  osservaTentativo,
  type OsservazioneEsito,
  type OsservatoreEsiti,
} from './osserva-esito-rentri'

function osservatoreSpia(): { osservatore: OsservatoreEsiti; chiamate: OsservazioneEsito[] } {
  const chiamate: OsservazioneEsito[] = []
  return {
    chiamate,
    osservatore: {
      osserva: o => {
        chiamate.push(o)
        return Promise.resolve()
      },
    },
  }
}

describe('osservaTentativo', () => {
  it('senza osservatore esegue solo l azione', async () => {
    await expect(
      osservaTentativo(undefined, 'FORMULARI', 't1', async () => ({ status: 200 }))
    ).resolves.toEqual({
      status: 200,
    })
  })

  it('registra servizio, tenant, status e durata di una risposta', async () => {
    const { osservatore, chiamate } = osservatoreSpia()
    const risposta = { status: 503, data: 'x' }
    const out = await osservaTentativo(osservatore, 'CA_RENTRI', 't1', async () => risposta)
    expect(out).toBe(risposta)
    expect(chiamate).toHaveLength(1)
    expect(chiamate[0]).toMatchObject({ servizio: 'CA_RENTRI', tenantId: 't1', esito: 503 })
    expect(chiamate[0].durataMs).toBeGreaterThanOrEqual(0)
  })

  it('un errore con response.status e rilanciato identico e osservato', async () => {
    const { osservatore, chiamate } = osservatoreSpia()
    const errore = Object.assign(new Error('boom'), { response: { status: 423 } })
    await expect(
      osservaTentativo(osservatore, 'FORMULARI', 't1', async () => {
        throw errore
      })
    ).rejects.toBe(errore)
    expect(chiamate[0].esito).toBe(423)
  })

  it('un errore di rete axios senza risposta vale TIMEOUT / codice', async () => {
    const { osservatore, chiamate } = osservatoreSpia()
    const timeout = Object.assign(new Error('t'), { isAxiosError: true, code: 'ECONNABORTED' })
    const rifiutata = Object.assign(new Error('r'), { isAxiosError: true, code: 'ECONNREFUSED' })
    await expect(
      osservaTentativo(osservatore, 'FORMULARI', 't', async () => {
        throw timeout
      })
    ).rejects.toBe(timeout)
    await expect(
      osservaTentativo(osservatore, 'FORMULARI', 't', async () => {
        throw rifiutata
      })
    ).rejects.toBe(rifiutata)
    expect(chiamate.map(c => c.esito)).toEqual(['TIMEOUT', 'ECONNREFUSED'])
  })

  it('un errore che non viene dall ente (nessuna risposta, nessun errore di rete) non si osserva', async () => {
    const { osservatore, chiamate } = osservatoreSpia()
    const errore = new Error('credenziale mancante')
    await expect(
      osservaTentativo(osservatore, 'FORMULARI', 't', async () => {
        throw errore
      })
    ).rejects.toBe(errore)
    expect(chiamate).toHaveLength(0)
  })

  it('un risultato senza status numerico non si osserva', async () => {
    const { osservatore, chiamate } = osservatoreSpia()
    await osservaTentativo(osservatore, 'FORMULARI', 't', async () => 'ok')
    expect(chiamate).toHaveLength(0)
  })

  it('un osservatore che rifiuta o lancia non fa fallire la chiamata', async () => {
    const rifiuta: OsservatoreEsiti = { osserva: () => Promise.reject(new Error('redis giu')) }
    const lancia: OsservatoreEsiti = {
      osserva: () => {
        throw new Error('sincrono')
      },
    }
    await expect(
      osservaTentativo(rifiuta, 'FORMULARI', 't', async () => ({ status: 200 }))
    ).resolves.toEqual({ status: 200 })
    await expect(
      osservaTentativo(lancia, 'FORMULARI', 't', async () => ({ status: 200 }))
    ).resolves.toEqual({ status: 200 })
    await new Promise(r => setImmediate(r)) // nessun unhandled rejection
  })

  it('un osservatore lento non rallenta la chiamata', async () => {
    const lento: OsservatoreEsiti = { osserva: () => new Promise<void>(() => undefined) }
    await expect(
      osservaTentativo(lento, 'FORMULARI', 't', async () => ({ status: 200 }))
    ).resolves.toEqual({ status: 200 })
  })
})
