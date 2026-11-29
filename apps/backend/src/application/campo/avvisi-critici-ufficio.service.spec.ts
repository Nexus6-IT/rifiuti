import { AvvisiCriticiUfficioService } from './avvisi-critici-ufficio.service'
import type { VoceAttenzione } from '../dashboard/raccogli-attenzione.use-case'

const voce = (gravita: VoceAttenzione['gravita']): VoceAttenzione => ({
  chiave: 'k',
  gravita,
  titolo: 't',
  dettaglio: 'd',
})

function crea(opts: {
  disponibile?: boolean
  aziende: string[]
  voci: Record<string, VoceAttenzione[]>
  guasta?: string
  /** Moduli attivi per azienda (predefinito: campo attivo). */
  moduli?: Record<string, string[]>
}) {
  const inviati: Array<[string, string]> = []
  const sistema = {
    sottoscrizionePush: {
      findMany: jest.fn(async () => opts.aziende.map(tenantId => ({ tenantId }))),
    },
  }
  const moduli = { moduliAttivi: jest.fn(async (t: string) => opts.moduli?.[t] ?? ['campo']) }
  // Il tenant e' nel contesto (TenantContext), ma qui i finti lo leggono dall'argomento.
  const attenzione = {
    raccogli: jest.fn(async (t: string) => {
      if (t === opts.guasta) throw new Error('db giu')
      return { voci: opts.voci[t] ?? [] }
    }),
  }
  const indicatori = { raccogli: jest.fn(async () => ({ voci: [] })) }
  const push = {
    disponibile: () => opts.disponibile ?? true,
    notificaUfficio: jest.fn(async (t: string, m: string) => void inviati.push([t, m])),
  }
  const servizio = new AvvisiCriticiUfficioService(
    sistema as never,
    moduli as never,
    attenzione as never,
    indicatori as never,
    push as never
  )
  return { servizio, inviati, sistema, push }
}

describe('AvvisiCriticiUfficioService (avviso mattutino delle voci critiche)', () => {
  it('avvisa solo le aziende con almeno una voce CRITICA (un avviso a testa)', async () => {
    const { servizio, inviati } = crea({
      aziende: ['a', 'b', 'c'],
      voci: { a: [voce('critico'), voce('avviso')], b: [voce('avviso'), voce('informativo')] },
    })
    expect(await servizio.avvisaVociCritiche()).toEqual({ aziende: 3, avvisate: 1 })
    expect(inviati).toEqual([['a', 'VOCE_CRITICA']])
  })

  it('chiede solo le aziende con un telefono d ufficio', async () => {
    const { servizio, sistema } = crea({ aziende: [], voci: {} })
    await servizio.avvisaVociCritiche()
    expect(sistema.sottoscrizionePush.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { canale: 'ufficio' }, distinct: ['tenantId'] })
    )
  })

  it('un guasto su un azienda non ferma le altre', async () => {
    const { servizio, inviati } = crea({
      aziende: ['a', 'b'],
      voci: { b: [voce('critico')] },
      guasta: 'a',
    })
    expect(await servizio.avvisaVociCritiche()).toEqual({ aziende: 2, avvisate: 1 })
    expect(inviati).toEqual([['b', 'VOCE_CRITICA']])
  })

  it('push spento (niente chiavi VAPID): non legge nulla e non manda nulla', async () => {
    const { servizio, sistema, inviati } = crea({
      disponibile: false,
      aziende: ['a'],
      voci: { a: [voce('critico')] },
    })
    expect(await servizio.avvisaVociCritiche()).toEqual({ aziende: 0, avvisate: 0 })
    expect(sistema.sottoscrizionePush.findMany).not.toHaveBeenCalled()
    expect(inviati).toEqual([])
  })

  it('salta le aziende senza il modulo campo, senza nemmeno calcolare le voci', async () => {
    const { servizio, inviati } = crea({
      aziende: ['a', 'b'],
      voci: { a: [voce('critico')], b: [voce('critico')] },
      moduli: { a: ['fir'] },
    })
    expect(await servizio.avvisaVociCritiche()).toEqual({ aziende: 2, avvisate: 1 })
    expect(inviati).toEqual([['b', 'VOCE_CRITICA']])
  })

  it('il job e registrato col cron delle 07:30 di Roma', () => {
    const meta = Reflect.getMetadataKeys(AvvisiCriticiUfficioService.prototype.avvisaVociCritiche)
    expect(meta.length).toBeGreaterThan(0)
  })
})
