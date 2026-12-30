import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { RentriCopieController } from './rentri-copie.controller'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { DomainException } from '../../domain/shared/domain-exception'
import {
  FirBloccatoAllInvioError,
  FirCartaceoContinuitaError,
} from '../../domain/fir/guardia-invio-rentri'
import { richiestaDiConferma } from '../../application/rentri/richiesta-di-conferma'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'

/** FIR in viaggio P10 — rotte della quarta copia digitale: ruolo effettivo, viste senza id interni, errori con `codice`. */
describe('RentriCopieController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const carica = { execute: jest.fn() }
  const aggiorna = { execute: jest.fn(), senzaFirLocale: jest.fn() }
  const conferma = { execute: jest.fn() }
  const leggi = { execute: jest.fn() }
  const copie = { elencaDaConfermare: jest.fn() }
  let controller: RentriCopieController

  const copia = (over: Record<string, unknown> = {}) => ({
    id: 'c1',
    tenantId: 'B',
    firId: 'f',
    numeroFir: 'N',
    ruolo: 'PRODUTTORE',
    stato: 'DA_CONFERMARE',
    identificativoEnte: 'ente-1',
    numIscrSito: 'OP',
    xfirSha256: 'a'.repeat(64),
    caricataIl: null,
    confermataIl: null,
    rilevataIl: new Date('2026-12-01'),
    aggiornataIl: new Date('2026-12-01'),
    ...over,
  })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriCopieController(
      carica as any,
      aggiorna as any,
      conferma as any,
      leggi as any,
      copie as any,
      { setContext: jest.fn(), debug: jest.fn(), error: jest.fn() } as any,
      ruolo as any
    )
  })

  it('GET :id/copie: vista senza tenant, identificativo dell ente ne hash', async () => {
    leggi.execute.mockResolvedValue({
      copie: [copia()],
      puoRestituire: false,
      ruoliDaConfermare: ['PRODUTTORE'],
    })
    const r = await controller.copieDelFir('f', 'B')
    expect(r.copie[0]).not.toHaveProperty('tenantId')
    expect(r.copie[0]).not.toHaveProperty('identificativoEnte')
    expect(r.copie[0]).not.toHaveProperty('xfirSha256')
    expect(r).toMatchObject({ puoRestituire: false, ruoliDaConfermare: ['PRODUTTORE'] })
  })

  it('GET copie/da-confermare: elenco con il firId', async () => {
    copie.elencaDaConfermare.mockResolvedValue([copia()])
    const r = await controller.daConfermare('B')
    expect(r).toHaveLength(1)
    expect(r[0].firId).toBe('f')
  })

  it('GET copie/senza-fir-locale: le copie dell ultimo giro, dai dati locali', async () => {
    const orfane = [{ numeroFir: 'X1', identificativoEnte: 'e1', ruolo: 'PRODUTTORE' }]
    aggiorna.senzaFirLocale.mockResolvedValue(orfane)
    expect(await controller.senzaFirLocale('B')).toEqual(orfane)
    expect(aggiorna.senzaFirLocale).toHaveBeenCalledWith('B')
    expect(aggiorna.execute).not.toHaveBeenCalled()
  })

  it('POST restituisci: ruolo effettivo, note allo use case, vista della copia', async () => {
    carica.execute.mockResolvedValue({ copia: copia({ ruolo: 'DESTINATARIO' }), giaPresente: true })
    const r = await controller.restituisci('f', 'B', 'u1', REQ, { note: 'ok' })
    expect(carica.execute).toHaveBeenCalledWith({
      firId: 'f',
      tenantId: 'B',
      note: 'ok',
      userId: 'u1',
    })
    expect(r.giaPresente).toBe(true)
    expect(r.copia.ruolo).toBe('DESTINATARIO')
  })

  /** Il corpo che arriva davvero al client: il filtro globale espone solo `error`, `message` e `details`. */
  const corpo = async (promessa: Promise<unknown>) => {
    const errore = await promessa.catch(e => e)
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    new HttpExceptionFilter({
      setContext: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
    } as any).catch(errore, {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ url: '/x', method: 'POST' }),
      }),
    } as any)
    return res.json.mock.calls[0][0]
  }

  it('POST restituisci: la conferma mostrata arriva allo use case; il vecchio booleano no', async () => {
    carica.execute.mockResolvedValue({
      copia: copia({ ruolo: 'DESTINATARIO' }),
      giaPresente: false,
    })
    const sedeConfermata = { nonVerificate: ['A'], principale: 'B' }
    await controller.restituisci('f', 'B', 'u1', REQ, { sedeConfermata })
    expect(carica.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ confermaSede: sedeConfermata })
    )
    await controller.restituisci('f', 'B', 'u1', REQ, { confermaSedeNonVerificata: true })
    expect(carica.execute.mock.calls[1][0].confermaSede).toBeUndefined()
  })

  it('409 della sede da confermare: codice in `error` e le unità in `details`', async () => {
    const conferma = { nonVerificate: ['A'], principale: 'B' }
    carica.execute.mockRejectedValue(richiestaDiConferma('COPIA_SEDE_DA_CONFERMARE', 'x', conferma))

    expect(await corpo(controller.restituisci('f', 'B', 'u1', REQ, {}))).toMatchObject({
      statusCode: 409,
      error: 'COPIA_SEDE_DA_CONFERMARE',
      message: 'x',
      details: { conferma },
    })
  })

  it('passa il tentativo confermato', async () => {
    carica.execute.mockResolvedValue({
      copia: copia({ ruolo: 'DESTINATARIO' }),
      giaPresente: false,
    })
    await controller.restituisci('f', 'B', 'u1', REQ, { tentativoConfermato: 't-1' })
    expect(carica.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ tentativoConfermato: 't-1' })
    )
  })

  it.each([
    ['COPIA_INVIO_PRECEDENTE_DA_CONFERMARE', { conferma: { tentativo: 't-1' } }],
    ['COPIA_INVIO_IN_ATTESA', {}],
  ])('409 %s: codice in `error`', async (regola, extra: { conferma?: object }) => {
    carica.execute.mockRejectedValue(
      extra.conferma
        ? richiestaDiConferma(regola, 'x', extra.conferma)
        : DomainException.businessRuleViolation(regola, 'x')
    )

    expect(await corpo(controller.restituisci('f', 'B', 'u1', REQ, {}))).toMatchObject({
      statusCode: 409,
      error: regola,
      message: 'x',
      ...(extra.conferma ? { details: extra } : {}),
    })
  })

  it('POST conferma: passa il ruolo', async () => {
    conferma.execute.mockResolvedValue({
      copia: copia({ stato: 'CONFERMATA' }),
      giaConfermata: false,
    })
    const r = await controller.conferma('f', 'B', 'u1', REQ, { ruolo: 'TRASPORTATORE' })
    expect(conferma.execute).toHaveBeenCalledWith({
      firId: 'f',
      tenantId: 'B',
      ruolo: 'TRASPORTATORE',
    })
    expect(r.copia.stato).toBe('CONFERMATA')
  })

  it('POST aggiorna: legge dall ente e restituisce le copie aggiornate', async () => {
    leggi.execute.mockResolvedValue({ copie: [], puoRestituire: true, ruoliDaConfermare: [] })
    aggiorna.execute.mockResolvedValue({})
    await controller.aggiorna('f', 'B', REQ)
    expect(aggiorna.execute).toHaveBeenCalledWith('B', { firId: 'f' })
  })

  it('consulente VIEWER nell azienda selezionata: 403 e nessuna chiamata', async () => {
    ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
    await expect(controller.restituisci('f', 'B', 'u1', REQ, {})).rejects.toBeInstanceOf(
      ForbiddenException
    )
    await expect(
      controller.conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
    ).rejects.toBeInstanceOf(ForbiddenException)
    await expect(controller.aggiorna('f', 'B', REQ)).rejects.toBeInstanceOf(ForbiddenException)
    expect(carica.execute).not.toHaveBeenCalled()
    expect(conferma.execute).not.toHaveBeenCalled()
    expect(aggiorna.execute).not.toHaveBeenCalled()
  })

  it.each([
    'COPIA_STATO_NON_AMMESSO',
    'COPIA_SOLO_DESTINATARIO',
    'COPIA_RIFIUTATA_DALL_ENTE',
    'COPIA_NON_CONSENTITA',
    'COPIA_NON_DISPONIBILE',
    'UNITA_LOCALE_MANCANTE',
    'XFIR_NON_DISPONIBILE',
  ])('%s: 409 con codice stabile', async codice => {
    carica.execute.mockRejectedValue(DomainException.businessRuleViolation(codice, 'Spiegazione'))
    const e: any = await controller.restituisci('f', 'B', 'u1', REQ, {}).catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse()).toMatchObject({ codice, message: 'Spiegazione' })
  })

  it('FIR bloccato all invio: 409 con il codice dedicato; FIR assente: 404', async () => {
    conferma.execute.mockRejectedValue(new FirBloccatoAllInvioError('f', 'importato'))
    const e: any = await controller
      .conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
      .catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse().codice).toBe(FirBloccatoAllInvioError.CODICE)
    leggi.execute.mockRejectedValue(DomainException.notFound('FIR', 'f'))
    await expect(controller.copieDelFir('f', 'B')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('K6b I2: FIR cartaceo di continuita: 409 col codice e il messaggio del cartaceo, non quelli dell importato', async () => {
    conferma.execute.mockRejectedValue(new FirCartaceoContinuitaError('fir-segreto'))
    const e: any = await controller
      .conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
      .catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse().codice).toBe('RENTRI_FIR_CARTACEO_CONTINUITA')
    expect(e.getResponse().message).toMatch(/cartaceo/i)
    expect(JSON.stringify(e.getResponse())).not.toMatch(/importato|fir-segreto/)
  })

  it('errore dell ente (5xx esaurito, 423): 503 col messaggio chiaro, mai un 500 generico', async () => {
    aggiorna.execute.mockRejectedValue(Object.assign(new Error('x'), { status: 502 }))
    leggi.execute.mockResolvedValue({ copie: [], puoRestituire: false, ruoliDaConfermare: [] })
    await expect(controller.aggiorna('f', 'B', REQ)).rejects.toBeInstanceOf(
      ServiceUnavailableException
    )
    conferma.execute.mockRejectedValue(Object.assign(new Error('x'), { status: 423 }))
    await expect(
      controller.conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
    ).rejects.toBeInstanceOf(ServiceUnavailableException)
  })

  it('503 solo per 5xx, 423/429, timeout e rete; un 400 dell ente resta 4xx col suo messaggio', async () => {
    for (const errore of [
      Object.assign(new Error('x'), { status: 423 }),
      Object.assign(new Error('x'), { status: 429 }),
      Object.assign(new Error('x'), { status: 500 }),
      Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }),
      Object.assign(new Error('boom'), { code: 'ECONNRESET' }),
      Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }),
    ]) {
      conferma.execute.mockRejectedValue(errore)
      await expect(
        controller.conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
      ).rejects.toBeInstanceOf(ServiceUnavailableException)
    }
    conferma.execute.mockRejectedValue(
      Object.assign(new Error('rifiutato'), { status: 400, problemDetail: 'Ruolo non valido' })
    )
    const e: any = await controller
      .conferma('f', 'B', 'u1', REQ, { ruolo: 'PRODUTTORE' })
      .catch(x => x)
    expect(e).toBeInstanceOf(BadRequestException)
    expect(e.message).toBe('Ruolo non valido')
  })

  it('le GET di sola lettura locale ammettono il VIEWER, le scritture no', () => {
    const ruoli = (metodo: keyof RentriCopieController) =>
      Reflect.getMetadata(ROLES_KEY, RentriCopieController.prototype[metodo] as any)
    expect(ruoli('copieDelFir')).toContain('VIEWER')
    expect(ruoli('daConfermare')).toContain('VIEWER')
    expect(ruoli('senzaFirLocale')).toContain('VIEWER')
    for (const m of ['aggiorna', 'restituisci', 'conferma'] as const) {
      expect(ruoli(m)).toBeUndefined() // eredita la classe: senza VIEWER
    }
    expect(Reflect.getMetadata(ROLES_KEY, RentriCopieController)).not.toContain('VIEWER')
  })
})
