import {
  LIMITE_VERSAMENTI_PER_GIRO,
  SOGLIA_STALLO_VERSAMENTO_MS,
  valutaConfigurazione,
  type ConfigurazioneValutata,
  type PacchettoValutato,
} from './elabora-versamento.service'

const pacchetto: PacchettoValutato = {
  tipo: 'REGISTRO',
  conservatore: 'fake',
  ambiente: 'TEST',
  idArchivio: 'ARCH-0',
  classeDocumentale: 'CL-REG',
}
const config: ConfigurazioneValutata = {
  conservatore: 'fake',
  ambiente: 'TEST',
  idArchivio: 'ARCH-0',
  tipiAttivi: ['REGISTRO', 'FIR', 'FATTURA'],
  classiDocumentali: { REGISTRO: 'CL-REG', FIR: 'CL-FIR', FATTURA: 'CL-FAT' },
  versamentoAttivo: true,
  verificata: true,
}

describe('valutaConfigurazione (la configurazione e` invariata rispetto alla preparazione?)', () => {
  it('invariata: ok', () => {
    expect(valutaConfigurazione(pacchetto, config)).toEqual({ esito: 'OK' })
  })

  it.each([
    ['conservatore', { conservatore: 'aruba' }, 'CAMBIO_CONSERVATORE'],
    ['ambiente', { ambiente: 'PRODUZIONE' }, 'CAMBIO_AMBIENTE'],
    ['archivio', { idArchivio: 'ARCH-1' }, 'CAMBIO_ARCHIVIO'],
    ['tipo tolto dai tipi attivi', { tipiAttivi: ['FIR'] }, 'TIPO_DISATTIVATO'],
    ['classe cambiata', { classiDocumentali: { REGISTRO: 'CL-NUOVA' } }, 'CAMBIO_CLASSE'],
  ] as const)('%s: annulla con il motivo di C4', (_nome, modifica, motivo) => {
    expect(valutaConfigurazione(pacchetto, { ...config, ...modifica } as never)).toEqual({
      esito: 'ANNULLA',
      motivo,
    })
  })

  it('stessa precedenza di C4: conservatore, ambiente, archivio, tipo, classe', () => {
    const tutto: ConfigurazioneValutata = {
      ...config,
      conservatore: 'aruba',
      ambiente: 'PRODUZIONE',
      idArchivio: 'X',
      tipiAttivi: [],
      classiDocumentali: {},
    }
    expect(valutaConfigurazione(pacchetto, tutto)).toEqual({
      esito: 'ANNULLA',
      motivo: 'CAMBIO_CONSERVATORE',
    })
    expect(valutaConfigurazione(pacchetto, { ...tutto, conservatore: 'fake' })).toEqual({
      esito: 'ANNULLA',
      motivo: 'CAMBIO_AMBIENTE',
    })
    expect(
      valutaConfigurazione(pacchetto, { ...tutto, conservatore: 'fake', ambiente: 'TEST' })
    ).toEqual({ esito: 'ANNULLA', motivo: 'CAMBIO_ARCHIVIO' })
    expect(
      valutaConfigurazione(pacchetto, {
        ...tutto,
        conservatore: 'fake',
        ambiente: 'TEST',
        idArchivio: 'ARCH-0',
      })
    ).toEqual({ esito: 'ANNULLA', motivo: 'TIPO_DISATTIVATO' })
  })

  it.each<Record<string, string>>([{}, { REGISTRO: '' }, { REGISTRO: '  ' }])(
    'classe assente o vuota in configurazione (%j): CLASSE_MANCANTE, non si annulla',
    classiDocumentali => {
      expect(valutaConfigurazione(pacchetto, { ...config, classiDocumentali })).toEqual({
        esito: 'CLASSE_MANCANTE',
      })
    }
  )

  it('versamento spento o non verificato: si attende, non si annulla', () => {
    expect(valutaConfigurazione(pacchetto, { ...config, versamentoAttivo: false })).toEqual({
      esito: 'ATTENDI',
      motivo: 'VERSAMENTO_NON_ATTIVO',
    })
    expect(valutaConfigurazione(pacchetto, { ...config, verificata: false })).toEqual({
      esito: 'ATTENDI',
      motivo: 'NON_VERIFICATA',
    })
  })

  it('un cambio di contenuto vince sull attesa', () => {
    expect(
      valutaConfigurazione(pacchetto, { ...config, versamentoAttivo: false, idArchivio: 'Z' })
    ).toEqual({ esito: 'ANNULLA', motivo: 'CAMBIO_ARCHIVIO' })
  })
})

describe('parametri del giro', () => {
  it('stallo a 15 minuti (piano §4.4) e un tetto di versamenti per giro', () => {
    expect(SOGLIA_STALLO_VERSAMENTO_MS).toBe(15 * 60_000)
    expect(LIMITE_VERSAMENTI_PER_GIRO).toBeGreaterThan(0)
  })
})
