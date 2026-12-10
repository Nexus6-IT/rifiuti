import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import { validate } from 'class-validator'
import { plainToInstance } from 'class-transformer'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { RICHIEDE_MODULO, SENZA_MODULO } from '../../core/decorators/richiede-modulo.decorator'
import {
  DichiarazioneDisservizioDto,
  RentriStatoEnteController,
  StoricoQueryDto,
} from './rentri-stato-ente.controller'

describe('RentriStatoEnteController', () => {
  const reflector = new Reflector()
  const proto = RentriStatoEnteController.prototype

  it('la lettura e per chi ha il modulo rentri, in sola lettura anche per VIEWER', () => {
    expect(reflector.get(RICHIEDE_MODULO, RentriStatoEnteController)).toEqual(['rentri'])
    expect(reflector.get(ROLES_KEY, proto.leggi)).toEqual([
      'SUPER_ADMIN',
      'ADMIN',
      'OPERATOR',
      'VIEWER',
    ])
    expect(Reflect.getMetadata(GUARDS_METADATA, RentriStatoEnteController)).toHaveLength(2)
  })

  it('lo storico ha gli stessi permessi della lettura e delega al servizio', async () => {
    expect(reflector.get(ROLES_KEY, proto.storico)).toEqual([
      'SUPER_ADMIN',
      'ADMIN',
      'OPERATOR',
      'VIEWER',
    ])
    expect(reflector.get(SENZA_MODULO, proto.storico)).toBeUndefined()
    const storico = jest.fn().mockResolvedValue([{ id: 'e' }])
    const c = new RentriStatoEnteController({ storico } as any, {} as any)
    await expect(c.storico({ servizio: 'FORMULARI', limite: 10 })).resolves.toEqual([{ id: 'e' }])
    expect(storico).toHaveBeenCalledWith({ servizio: 'FORMULARI', limite: 10 })
  })

  describe('DTO dello storico', () => {
    const errori = async (q: object) =>
      (await validate(plainToInstance(StoricoQueryDto, q))).map(e => e.property)
    it('accetta niente, servizio valido e limite 1..200 (anche come stringa)', async () => {
      expect(await errori({})).toEqual([])
      expect(await errori({ servizio: 'CODIFICHE', limite: '200' })).toEqual([])
    })
    it('rifiuta servizio sconosciuto e limite fuori intervallo', async () => {
      expect(await errori({ servizio: 'ALTRO' })).toContain('servizio')
      expect(await errori({ limite: '0' })).toContain('limite')
      expect(await errori({ limite: '201' })).toContain('limite')
      expect(await errori({ limite: 'x' })).toContain('limite')
    })
  })

  it('la dichiarazione e SOLO del SUPER_ADMIN e non dipende dal modulo', () => {
    expect(reflector.get(ROLES_KEY, proto.dichiarazione)).toEqual(['SUPER_ADMIN'])
    expect(reflector.get(SENZA_MODULO, proto.dichiarazione)).toEqual(expect.any(String))
  })

  it('leggi delega al servizio', async () => {
    const vista = { servizi: [], continuitaConsigliata: false, aggiornatoIl: 'x' }
    const c = new RentriStatoEnteController(
      { leggi: jest.fn().mockResolvedValue(vista) } as any,
      {} as any
    )
    await expect(c.leggi()).resolves.toBe(vista)
  })

  it('la dichiarazione passa utente e corpo e risponde per servizio', async () => {
    const execute = jest.fn().mockResolvedValue([
      { servizio: 'FORMULARI', esito: 'TRANSIZIONE', evento: { id: 'e' } },
      { servizio: 'CA_RENTRI', esito: 'GIA_IN_STATO', evento: null },
    ])
    const c = new RentriStatoEnteController({} as any, { execute } as any)
    const r = await c.dichiarazione(
      {
        stato: 'NON_DISPONIBILE',
        servizi: ['FORMULARI', 'CA_RENTRI'],
        motivo: 'avviso ufficiale del RENTRI',
      },
      { user: { id: 'u1' } }
    )
    expect(execute).toHaveBeenCalledWith({
      servizi: ['FORMULARI', 'CA_RENTRI'],
      stato: 'NON_DISPONIBILE',
      motivo: 'avviso ufficiale del RENTRI',
      utenteId: 'u1',
    })
    expect(r.servizi).toEqual([
      { servizio: 'FORMULARI', esito: 'TRANSIZIONE' },
      { servizio: 'CA_RENTRI', esito: 'GIA_IN_STATO' },
    ])
  })

  describe('DTO della dichiarazione', () => {
    const errori = async (corpo: object) =>
      (await validate(plainToInstance(DichiarazioneDisservizioDto, corpo))).map(e => e.property)

    const M = 'motivo abbastanza lungo'
    it('accetta stato, servizi e motivo validi', async () => {
      expect(await errori({ stato: 'REVOCA', motivo: M })).toEqual([])
      expect(await errori({ stato: 'NON_DISPONIBILE', servizi: ['FORMULARI'], motivo: M })).toEqual(
        []
      )
    })
    it('rifiuta stati e servizi non ammessi, doppioni, motivo mancante, corto o troppo lungo', async () => {
      expect(await errori({ stato: 'OPERATIVO', motivo: M })).toContain('stato')
      expect(await errori({ stato: 'REVOCA', servizi: ['ALTRO'], motivo: M })).toContain('servizi')
      expect(
        await errori({ stato: 'REVOCA', servizi: ['FORMULARI', 'FORMULARI'], motivo: M })
      ).toContain('servizi')
      expect(await errori({ stato: 'REVOCA' })).toContain('motivo')
      expect(await errori({ stato: 'REVOCA', motivo: 'corto' })).toContain('motivo')
      expect(await errori({ stato: 'REVOCA', motivo: 'x'.repeat(501) })).toContain('motivo')
    })
  })
})
