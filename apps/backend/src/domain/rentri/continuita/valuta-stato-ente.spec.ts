import { classificaEsito } from './classifica-esito'
import { SOGLIE_DEFAULT } from './soglie'
import {
  valutaStatoEnte,
  type FinestraEsiti,
  type SondeRecenti,
  type StatoPrecedente,
} from './valuta-stato-ente'

const ORA = new Date('2026-12-09T12:00:00Z')
const minFa = (m: number) => new Date(ORA.getTime() - m * 60_000)

const finestraVuota: FinestraEsiti = {
  totale: 0,
  ok: 0,
  lenti: 0,
  indisponibili: 0,
  aziendeConIndisponibili: 0,
  okConsecutivi: 0,
  ultimoIndisponibileIl: null,
}
const f = (p: Partial<FinestraEsiti>): FinestraEsiti => ({ ...finestraVuota, ...p })
const nessunaSonda: SondeRecenti = {
  attiva: false,
  fallitiConsecutivi: 0,
  okConsecutivi: 0,
  warning: false,
}
const sonda = (p: Partial<SondeRecenti>): SondeRecenti => ({ ...nessunaSonda, attiva: true, ...p })
const prec = (stato: StatoPrecedente['stato'], dal = minFa(60)): StatoPrecedente => ({ stato, dal })
const val = (p: StatoPrecedente, fin: FinestraEsiti, s: SondeRecenti = nessunaSonda) =>
  valutaStatoEnte(p, fin, s, ORA, SOGLIE_DEFAULT)

describe('valutaStatoEnte: transizioni (§3.3)', () => {
  it('SCONOSCIUTO -> OPERATIVO al primo esito OK', () => {
    const r = val(prec('SCONOSCIUTO'), f({ totale: 1, ok: 1, okConsecutivi: 1 }))
    expect(r.stato).toBe('OPERATIVO')
    expect(r.cambiato).toBe(true)
    expect(r.dal).toEqual(ORA)
  })

  it('SCONOSCIUTO -> OPERATIVO anche con una sonda OK', () => {
    expect(val(prec('SCONOSCIUTO'), finestraVuota, sonda({ okConsecutivi: 1 })).stato).toBe(
      'OPERATIVO'
    )
  })

  it('OPERATIVO -> LENTO con quota lenti+congestione >= 30%', () => {
    const r = val(prec('OPERATIVO'), f({ totale: 10, ok: 7, lenti: 3 }))
    expect(r.stato).toBe('LENTO')
  })

  it('OPERATIVO -> LENTO se la sonda dice Warning', () => {
    expect(val(prec('OPERATIVO'), finestraVuota, sonda({ warning: true })).stato).toBe('LENTO')
  })

  it('LENTO -> OPERATIVO sotto 10% per un intera finestra', () => {
    const r = val(prec('LENTO', minFa(6)), f({ totale: 20, ok: 19, lenti: 1 }))
    expect(r.stato).toBe('OPERATIVO')
  })

  it('OPERATIVO -> NON_DISPONIBILE: >=6 esiti, >=50% indisponibili, >=2 aziende', () => {
    const r = val(
      prec('OPERATIVO'),
      f({ totale: 6, indisponibili: 3, ok: 3, aziendeConIndisponibili: 2 })
    )
    expect(r.stato).toBe('NON_DISPONIBILE')
  })

  it('LENTO -> NON_DISPONIBILE con la stessa regola', () => {
    const r = val(prec('LENTO'), f({ totale: 8, indisponibili: 8, aziendeConIndisponibili: 3 }))
    expect(r.stato).toBe('NON_DISPONIBILE')
  })

  it('un solo tenant: la sonda porta a NON_DISPONIBILE solo dopo 2 fallimenti consecutivi', () => {
    const fin = f({ totale: 8, indisponibili: 8, aziendeConIndisponibili: 1 })
    expect(val(prec('OPERATIVO'), fin, sonda({ fallitiConsecutivi: 1 })).stato).toBe('OPERATIVO')
    expect(val(prec('OPERATIVO'), fin, sonda({ fallitiConsecutivi: 2 })).stato).toBe(
      'NON_DISPONIBILE'
    )
  })

  it('SCONOSCIUTO -> NON_DISPONIBILE per via passiva (2 aziende)', () => {
    const r = val(
      prec('SCONOSCIUTO'),
      f({ totale: 6, indisponibili: 6, aziendeConIndisponibili: 2 })
    )
    expect(r.stato).toBe('NON_DISPONIBILE')
    expect(r.motivo).toBe('QUOTA_INDISPONIBILE')
  })

  it('LENTO -> NON_DISPONIBILE per sole sonde', () => {
    expect(val(prec('LENTO'), finestraVuota, sonda({ fallitiConsecutivi: 2 })).stato).toBe(
      'NON_DISPONIBILE'
    )
  })

  it('IN_RIPRESA -> NON_DISPONIBILE con una sonda fallita', () => {
    const r = val(
      prec('IN_RIPRESA', minFa(5)),
      f({ totale: 3, ok: 3, okConsecutivi: 3 }),
      sonda({ fallitiConsecutivi: 1 })
    )
    expect(r.stato).toBe('NON_DISPONIBILE')
    expect(r.motivo).toBe('NUOVO_INDISPONIBILE')
  })

  it('OPERATIVO -> NON_DISPONIBILE con 2 sonde consecutive fallite', () => {
    expect(val(prec('OPERATIVO'), finestraVuota, sonda({ fallitiConsecutivi: 2 })).stato).toBe(
      'NON_DISPONIBILE'
    )
  })

  it('SCONOSCIUTO -> NON_DISPONIBILE con la stessa regola (estensione: ente giu al primo avvio)', () => {
    expect(val(prec('SCONOSCIUTO'), finestraVuota, sonda({ fallitiConsecutivi: 2 })).stato).toBe(
      'NON_DISPONIBILE'
    )
  })

  it('NON_DISPONIBILE -> IN_RIPRESA con 2 sonde OK consecutive', () => {
    expect(val(prec('NON_DISPONIBILE'), finestraVuota, sonda({ okConsecutivi: 2 })).stato).toBe(
      'IN_RIPRESA'
    )
  })

  it('NON_DISPONIBILE -> IN_RIPRESA con 3 esiti OK reali', () => {
    expect(val(prec('NON_DISPONIBILE'), f({ totale: 3, ok: 3, okConsecutivi: 3 })).stato).toBe(
      'IN_RIPRESA'
    )
  })

  it('IN_RIPRESA -> OPERATIVO dopo RENTRI_CONTINUITA_RIENTRO_S senza INDISPONIBILE', () => {
    const r = val(prec('IN_RIPRESA', minFa(11)), f({ totale: 10, ok: 10, okConsecutivi: 10 }))
    expect(r.stato).toBe('OPERATIVO')
  })

  it('IN_RIPRESA -> NON_DISPONIBILE con un nuovo INDISPONIBILE', () => {
    const r = val(
      prec('IN_RIPRESA', minFa(5)),
      f({
        totale: 4,
        ok: 3,
        indisponibili: 1,
        aziendeConIndisponibili: 1,
        ultimoIndisponibileIl: minFa(1),
      })
    )
    expect(r.stato).toBe('NON_DISPONIBILE')
  })
})

describe('valutaStatoEnte: non-transizioni', () => {
  const resta = (r: ReturnType<typeof val>, stato: StatoPrecedente['stato']) => {
    expect(r.stato).toBe(stato)
    expect(r.cambiato).toBe(false)
  }

  it('un solo tenant al 100% di errori senza sonda resta OPERATIVO', () => {
    resta(
      val(prec('OPERATIVO'), f({ totale: 20, indisponibili: 20, aziendeConIndisponibili: 1 })),
      'OPERATIVO'
    )
  })

  it('5 esiti tutti falliti, 3 aziende: nessuna decisione', () => {
    resta(
      val(prec('OPERATIVO'), f({ totale: 5, indisponibili: 5, aziendeConIndisponibili: 3 })),
      'OPERATIVO'
    )
  })

  it('49% di indisponibili resta OPERATIVO', () => {
    resta(
      val(
        prec('OPERATIVO'),
        f({ totale: 100, ok: 51, indisponibili: 49, aziendeConIndisponibili: 5 })
      ),
      'OPERATIVO'
    )
  })

  it('una sola sonda fallita non basta', () => {
    resta(val(prec('OPERATIVO'), finestraVuota, sonda({ fallitiConsecutivi: 1 })), 'OPERATIVO')
  })

  it('LENTO resta LENTO se la quota e ancora sopra il 10%', () => {
    resta(val(prec('LENTO', minFa(10)), f({ totale: 20, ok: 17, lenti: 3 })), 'LENTO')
  })

  it('LENTO resta LENTO se non e passata una finestra intera', () => {
    resta(val(prec('LENTO', minFa(2)), f({ totale: 20, ok: 20 })), 'LENTO')
  })

  it('LENTO -> OPERATIVO con la sola sonda: sonde ok, nessun traffico, finestra trascorsa', () => {
    const r = val(
      prec('LENTO', minFa(6)),
      finestraVuota,
      sonda({ okConsecutivi: SOGLIE_DEFAULT.sondeOk })
    )
    expect(r.stato).toBe('OPERATIVO')
    expect(r.cambiato).toBe(true)
    expect(r.motivo).toBe('RIENTRO_LENTO_SONDA')
  })

  it('LENTO resta LENTO con la sola sonda se la sonda dice ancora Warning', () => {
    resta(
      val(
        prec('LENTO', minFa(6)),
        finestraVuota,
        sonda({ okConsecutivi: SOGLIE_DEFAULT.sondeOk, warning: true })
      ),
      'LENTO'
    )
  })

  it('LENTO resta LENTO con la sola sonda se non e passata una finestra intera', () => {
    resta(
      val(prec('LENTO', minFa(2)), finestraVuota, sonda({ okConsecutivi: SOGLIE_DEFAULT.sondeOk })),
      'LENTO'
    )
  })

  it('LENTO resta LENTO con la sonda con meno ok consecutivi del necessario', () => {
    resta(
      val(
        prec('LENTO', minFa(6)),
        finestraVuota,
        sonda({ okConsecutivi: SOGLIE_DEFAULT.sondeOk - 1 })
      ),
      'LENTO'
    )
  })

  it('LENTO resta LENTO se la sonda e spenta e non c e traffico (comportamento attuale)', () => {
    resta(val(prec('LENTO', minFa(6)), finestraVuota, nessunaSonda), 'LENTO')
  })

  it('LENTO resta LENTO con traffico lento al 30% anche con sonde ok', () => {
    resta(
      val(
        prec('LENTO', minFa(6)),
        f({ totale: 10, ok: 7, lenti: 3 }),
        sonda({ okConsecutivi: SOGLIE_DEFAULT.sondeOk })
      ),
      'LENTO'
    )
  })

  it('LENTO -> OPERATIVO per traffico sotto la quota, motivo passivo invariato', () => {
    const r = val(prec('LENTO', minFa(6)), f({ totale: 20, ok: 19, lenti: 1 }))
    expect(r.motivo).toBe('RIENTRO_LENTO')
  })

  it('LENTO resta LENTO finche la sonda dice Warning', () => {
    resta(
      val(prec('LENTO', minFa(10)), f({ totale: 20, ok: 20 }), sonda({ warning: true })),
      'LENTO'
    )
  })

  it('NON_DISPONIBILE resta tale con 2 esiti OK e una sola sonda OK', () => {
    resta(
      val(
        prec('NON_DISPONIBILE'),
        f({ totale: 2, ok: 2, okConsecutivi: 2 }),
        sonda({ okConsecutivi: 1 })
      ),
      'NON_DISPONIBILE'
    )
  })

  it('IN_RIPRESA resta tale prima del rientro', () => {
    resta(
      val(prec('IN_RIPRESA', minFa(5)), f({ totale: 5, ok: 5, okConsecutivi: 5 })),
      'IN_RIPRESA'
    )
  })

  it('SCONOSCIUTO senza esiti e senza sonde resta SCONOSCIUTO', () => {
    resta(val(prec('SCONOSCIUTO'), finestraVuota), 'SCONOSCIUTO')
  })

  it('401/403/423 classificati come PROBLEMA_AZIENDA non entrano nella finestra: nessun cambio', () => {
    const esiti = [401, 403, 423, 401, 403, 423, 401, 403, 423, 401].map(s =>
      classificaEsito(s, 50, SOGLIE_DEFAULT.latenzaLentaMs)
    )
    expect(new Set(esiti)).toEqual(new Set(['PROBLEMA_AZIENDA']))
    // Chi aggrega scarta PROBLEMA_AZIENDA: la finestra dell ente resta vuota.
    const contati = esiti.filter(e => e !== 'PROBLEMA_AZIENDA')
    const fin = f({ totale: contati.length, indisponibili: contati.length })
    resta(val(prec('OPERATIVO'), fin, sonda({ okConsecutivi: 1 })), 'OPERATIVO')
  })

  it('OPERATIVO non salta a IN_RIPRESA', () => {
    resta(
      val(
        prec('OPERATIVO'),
        f({ totale: 5, ok: 5, okConsecutivi: 5 }),
        sonda({ okConsecutivi: 3 })
      ),
      'OPERATIVO'
    )
  })
})

describe('valutaStatoEnte: dettagli', () => {
  it('quando non cambia mantiene la data dello stato precedente', () => {
    const dal = minFa(42)
    expect(val(prec('OPERATIVO', dal), finestraVuota).dal).toEqual(dal)
  })

  it('espone un motivo', () => {
    expect(val(prec('OPERATIVO'), f({ totale: 10, ok: 7, lenti: 3 })).motivo).toBe('QUOTA_LENTO')
  })

  it('le soglie sono lette da quelle passate (non dai default)', () => {
    const r = valutaStatoEnte(
      prec('OPERATIVO'),
      f({ totale: 3, indisponibili: 3, aziendeConIndisponibili: 2 }),
      nessunaSonda,
      ORA,
      { ...SOGLIE_DEFAULT, minEsiti: 3 }
    )
    expect(r.stato).toBe('NON_DISPONIBILE')
  })
})
