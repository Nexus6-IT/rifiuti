import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { RentriXfirController } from './rentri-xfir.controller'
import { Reflector } from '@nestjs/core'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { DomainException } from '../../domain/shared/domain-exception'

/** FIR in viaggio P9 — rotte xFIR: ruolo effettivo, stream del file, vista senza contenuto, errori con `codice`. */
describe('RentriXfirController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const scarica = { execute: jest.fn() }
  const valida = { execute: jest.fn() }
  const elenca = { execute: jest.fn() }
  const leggi = { execute: jest.fn() }
  let controller: RentriXfirController

  const res = () => {
    const r: any = { set: jest.fn(), send: jest.fn() }
    return r
  }

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriXfirController(
      scarica as any,
      valida as any,
      elenca as any,
      leggi as any,
      { setContext: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as any,
      ruolo as any
    )
  })

  describe('GET :id/xfir', () => {
    it('trasmette lo ZIP come allegato con nome ripulito, origine MANUALE', async () => {
      const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])
      scarica.execute.mockResolvedValue({ nomeFile: 'xFIR "x"\r\n.zip', contenuto: zip })
      const r = res()
      await controller.scarica('f', 'B', 'u1', REQ, r)
      expect(scarica.execute).toHaveBeenCalledWith({
        firId: 'f',
        tenantId: 'B',
        origine: 'MANUALE',
        identificativoDestinatario: undefined,
      })
      const intestazioni = r.set.mock.calls[0][0]
      expect(intestazioni['Content-Type']).toBe('application/zip')
      expect(intestazioni['Content-Disposition']).toBe('attachment; filename="xFIR__x___.zip"')
      expect(intestazioni['Content-Length']).toBe(zip.length)
      expect(r.send).toHaveBeenCalledWith(zip)
    })

    it('consulente VIEWER nell azienda selezionata: 403 e nessuna chiamata', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(controller.scarica('f', 'B', 'u1', REQ, res())).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(scarica.execute).not.toHaveBeenCalled()
    })

    it('identificativo del destinatario non valido: 400 prima di chiamare lo use case', async () => {
      await expect(
        controller.scarica('f', 'B', 'u1', REQ, res(), 'ab; DROP')
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        controller.scarica('f', 'B', 'u1', REQ, res(), 'A'.repeat(21))
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(scarica.execute).not.toHaveBeenCalled()
    })

    it('identificativo valido passato allo use case', async () => {
      scarica.execute.mockResolvedValue({ nomeFile: 'a.zip', contenuto: Buffer.from('PK') })
      await controller.scarica('f', 'B', 'u1', REQ, res(), '01234567890')
      expect(scarica.execute).toHaveBeenCalledWith(
        expect.objectContaining({ identificativoDestinatario: '01234567890' })
      )
    })

    it.each([
      'XFIR_NON_DISPONIBILE',
      'XFIR_NON_TROVATO',
      'XFIR_NON_CONSENTITO',
      'XFIR_NON_VALIDO',
      'XFIR_TROPPO_GRANDE',
      'FIR_NON_LEGATO_RENTRI',
    ])('%s: 409 con codice stabile', async codice => {
      scarica.execute.mockRejectedValue(
        DomainException.businessRuleViolation(codice, 'Spiegazione')
      )
      const e: any = await controller.scarica('f', 'B', 'u1', REQ, res()).catch(x => x)
      expect(e).toBeInstanceOf(ConflictException)
      expect(e.getResponse()).toMatchObject({ codice, message: 'Spiegazione' })
    })

    it('FIR non trovato: 404; errore non di dominio propaga com e', async () => {
      scarica.execute.mockRejectedValue(DomainException.notFound('FIR', 'f'))
      await expect(controller.scarica('f', 'B', 'u1', REQ, res())).rejects.toBeInstanceOf(
        NotFoundException
      )
      const boom = new Error('rete')
      scarica.execute.mockRejectedValue(boom)
      await expect(controller.scarica('f', 'B', 'u1', REQ, res())).rejects.toBe(boom)
    })
  })

  describe('ruoli (B1)', () => {
    const ruoliDi = (metodo: keyof RentriXfirController) =>
      new Reflector().getAllAndOverride<string[]>(ROLES_KEY, [
        RentriXfirController.prototype[metodo] as any,
        RentriXfirController,
      ])
    it('le rotte di sola lettura locale ammettono il VIEWER', () => {
      for (const m of [
        'versioni',
        'scaricaUltimaArchiviata',
        'scaricaVersioneArchiviata',
      ] as const) {
        expect(ruoliDi(m)).toContain('VIEWER')
      }
    })
    it('le rotte che chiamano l ente restano senza VIEWER', () => {
      for (const m of ['scarica', 'valida'] as const) {
        expect(ruoliDi(m)).not.toContain('VIEWER')
      }
    })
  })

  describe('M3: GET :id/xfir/versioni/.../contenuto (archivio locale)', () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 9])
    it('per id: trasmette lo ZIP dall archivio, senza ruolo effettivo ne chiamata all ente', async () => {
      leggi.execute.mockResolvedValue({ nomeFile: 'a "b".zip', numeroFir: 'N', contenuto: zip })
      const r = res()
      await controller.scaricaVersioneArchiviata('f', 'x1', 'B', r)
      expect(leggi.execute).toHaveBeenCalledWith('f', 'B', 'x1')
      expect(scarica.execute).not.toHaveBeenCalled()
      expect(ruolo.ruoloEffettivo).not.toHaveBeenCalled()
      expect(r.set.mock.calls[0][0]['Content-Disposition']).toBe('attachment; filename="a__b_.zip"')
      expect(r.send).toHaveBeenCalledWith(zip)
    })
    it('l ultima: senza id; nome di ripiego dal numero FIR', async () => {
      leggi.execute.mockResolvedValue({ nomeFile: null, numeroFir: 'N1', contenuto: zip })
      const r = res()
      await controller.scaricaUltimaArchiviata('f', 'B', r)
      expect(leggi.execute).toHaveBeenCalledWith('f', 'B', undefined)
      expect(r.set.mock.calls[0][0]['Content-Disposition']).toBe(
        'attachment; filename="xFIR-N1.zip"'
      )
    })
    it('non trovato: 404', async () => {
      leggi.execute.mockRejectedValue(DomainException.notFound('xFIR archiviato', 'x'))
      await expect(controller.scaricaUltimaArchiviata('f', 'B', res())).rejects.toBeInstanceOf(
        NotFoundException
      )
    })
  })

  describe('GET :id/xfir/versioni', () => {
    it('restituisce la vista: nessun contenuto, validazione null se non validato', async () => {
      elenca.execute.mockResolvedValue([
        {
          id: 'x1',
          tenantId: 'B',
          firId: 'f',
          numeroFir: 'N',
          sha256: 'a'.repeat(64),
          dimensione: 10,
          nomeFile: 'a.zip',
          statoFormulario: 'Accettato',
          scaricatoIl: new Date('2026-12-04T10:00:00Z'),
          origine: 'AUTOMATICO',
          esitoValidazione: null,
          validatoIl: null,
        },
        {
          id: 'x2',
          tenantId: 'B',
          firId: 'f',
          numeroFir: 'N',
          sha256: 'b'.repeat(64),
          dimensione: 12,
          nomeFile: null,
          statoFormulario: null,
          scaricatoIl: new Date('2026-12-03T10:00:00Z'),
          origine: 'MANUALE',
          esitoValidazione: { errore: true, validazione: [{ campo: 'xfir' }], transazioneId: 't' },
          validatoIl: new Date('2026-12-03T10:01:00Z'),
        },
      ])
      const v = await controller.versioni('f', 'B')
      expect(v[0].validazione).toBeNull()
      expect(v[1].validazione).toMatchObject({ valido: false, messaggi: [{ campo: 'xfir' }] })
      for (const x of v) {
        expect(x).not.toHaveProperty('tenantId')
        expect(x).not.toHaveProperty('firId')
        expect(x).not.toHaveProperty('contenuto')
      }
    })

    it('FIR di un altro tenant: 404', async () => {
      elenca.execute.mockRejectedValue(DomainException.notFound('FIR', 'f'))
      await expect(controller.versioni('f', 'B')).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('POST :id/xfir/valida', () => {
    it("restituisce l'esito dell'ente con la versione validata", async () => {
      valida.execute.mockResolvedValue({
        valido: false,
        errore: true,
        validazione: [{ codice_messaggio: 'firma non valida' }],
        scaricatoOra: true,
        xfir: {
          id: 'x1',
          tenantId: 'B',
          firId: 'f',
          numeroFir: 'N',
          sha256: 'a'.repeat(64),
          dimensione: 10,
          nomeFile: null,
          statoFormulario: null,
          scaricatoIl: new Date(),
          origine: 'MANUALE',
          esitoValidazione: { errore: true, validazione: [], transazioneId: 't' },
          validatoIl: new Date(),
        },
      })
      const r = await controller.valida('f', 'B', 'u1', REQ)
      expect(valida.execute).toHaveBeenCalledWith({ firId: 'f', tenantId: 'B' })
      expect(r).toMatchObject({
        valido: false,
        messaggi: [{ codice_messaggio: 'firma non valida' }],
        scaricatoOra: true,
      })
      expect(r.xfir).not.toHaveProperty('tenantId')
    })

    it('VIEWER: 403; validazione non conclusa: 409 con codice', async () => {
      ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
      await expect(controller.valida('f', 'B', 'u1', REQ)).rejects.toBeInstanceOf(
        ForbiddenException
      )
      expect(valida.execute).not.toHaveBeenCalled()
      ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
      valida.execute.mockRejectedValue(
        DomainException.businessRuleViolation('XFIR_VALIDAZIONE_NON_CONCLUSA', 'Riprova')
      )
      const e: any = await controller.valida('f', 'B', 'u1', REQ).catch(x => x)
      expect(e).toBeInstanceOf(ConflictException)
      expect(e.getResponse().codice).toBe('XFIR_VALIDAZIONE_NON_CONCLUSA')
    })
  })
})
