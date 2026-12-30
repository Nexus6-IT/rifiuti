import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { RentriTrasmissioniController } from './rentri-trasmissioni.controller'
import { DomainException } from '../../domain/shared/domain-exception'
import { FirBloccatoAllInvioError } from '../../domain/fir/guardia-invio-rentri'
import { richiestaDiConferma } from '../../application/rentri/richiesta-di-conferma'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'

/** FIR in viaggio P12 — rotte della trasmissione dei pericolosi: ruolo effettivo, viste senza dati interni, errori con `codice`. */
describe('RentriTrasmissioniController', () => {
  const REQ = { user: { id: 'u1', role: 'ADMIN', tenantId: 'A', email: 'mario@azienda.it' } }
  const ruolo = { ruoloEffettivo: jest.fn() }
  const trasmetti = { execute: jest.fn() }
  const annulla = { execute: jest.fn() }
  const leggi = { perFir: jest.fn(), elenca: jest.fn() }
  const daTrasmettere = { execute: jest.fn() }
  let controller: RentriTrasmissioniController

  const riga = (over: Record<string, unknown> = {}) => ({
    id: 't1',
    tenantId: 'B',
    firId: 'f',
    numeroFir: 'N',
    numIscrSito: 'OP1234ABC000002-AB0002',
    numIscrSitoProduttore: null,
    identificativoEnte: 'ente-1',
    transazioneEstrazioneId: 'tx-1',
    stato: 'TRASMESSA',
    xfirSha256: 'a'.repeat(64),
    codiceEer: '150110*',
    sostituitaDaId: null,
    errore: null,
    utenteId: 'u1',
    trasmessaIl: new Date('2026-12-01'),
    annullataIl: null,
    creataIl: new Date('2026-12-01'),
    aggiornataIl: new Date('2026-12-01'),
    ...over,
  })

  beforeEach(() => {
    jest.resetAllMocks()
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    controller = new RentriTrasmissioniController(
      trasmetti as any,
      annulla as any,
      leggi as any,
      daTrasmettere as any,
      { setContext: jest.fn(), debug: jest.fn(), error: jest.fn() } as any,
      ruolo as any
    )
  })

  it('GET fir/:id/trasmissioni: vista senza tenant, hash dell’xFIR e utente', async () => {
    leggi.perFir.mockResolvedValue({
      trasmissioni: [riga()],
      pericoloso: true,
      puoTrasmettere: true,
      puoTrasmetterePerConto: false,
      inVigore: riga(),
    })
    const r = await controller.delFir('f', 'B')
    for (const v of [r.trasmissioni[0], r.inVigore!]) {
      expect(v).not.toHaveProperty('tenantId')
      expect(v).not.toHaveProperty('xfirSha256')
      expect(v).not.toHaveProperty('utenteId')
      expect(v).not.toHaveProperty('transazioneEstrazioneId')
    }
    expect(r).toMatchObject({ pericoloso: true, puoTrasmettere: true })
  })

  it('GET trasmissioni: converte le date dei filtri e passa pagina e dimensione', async () => {
    leggi.elenca.mockResolvedValue({ righe: [riga()], totale: 1, pagina: 2, perPagina: 10 })
    const r = await controller.elenco('B', {
      stato: 'TRASMESSA',
      numeroFir: 'N',
      da: '2026-12-01T00:00:00Z',
      a: '2026-12-31T00:00:00Z',
      pagina: 2,
      perPagina: 10,
    })
    expect(leggi.elenca).toHaveBeenCalledWith('B', {
      firId: undefined,
      numeroFir: 'N',
      stato: 'TRASMESSA',
      da: new Date('2026-12-01T00:00:00Z'),
      a: new Date('2026-12-31T00:00:00Z'),
      pagina: 2,
      perPagina: 10,
    })
    expect(r).toMatchObject({ totale: 1, pagina: 2 })
    expect(r.righe[0]).not.toHaveProperty('tenantId')
  })

  it('GET trasmissioni/da-trasmettere: passa il tenant e restituisce l elenco col termine indicativo', async () => {
    daTrasmettere.execute.mockResolvedValue({ giorniTermineIndicativo: 5, fir: [] })
    expect(await controller.elencoDaTrasmettere('B')).toEqual({
      giorniTermineIndicativo: 5,
      fir: [],
    })
    expect(daTrasmettere.execute).toHaveBeenCalledWith('B')
  })

  it('POST trasmissione: ruolo effettivo, opzioni allo use case, vista con la sostituita', async () => {
    trasmetti.execute.mockResolvedValue({
      trasmissione: riga({ id: 't2' }),
      sostituita: riga({ id: 't1', stato: 'ANNULLATA', sostituitaDaId: 't2' }),
    })
    const r = await controller.trasmettiDati('f', 'B', 'u1', REQ, {
      numIscrSitoProduttore: 'OP9999XYZ000009-ZZ9999',
      sostituisci: true,
    })
    expect(ruolo.ruoloEffettivo).toHaveBeenCalled()
    expect(trasmetti.execute).toHaveBeenCalledWith({
      firId: 'f',
      tenantId: 'B',
      utenteId: 'u1',
      numIscrSitoProduttore: 'OP9999XYZ000009-ZZ9999',
      sostituisci: true,
    })
    expect(r.trasmissione.id).toBe('t2')
    expect(r.sostituita?.stato).toBe('ANNULLATA')
  })

  it('DELETE trasmissioni/:id: ruolo effettivo e vista', async () => {
    ruolo.ruoloEffettivo.mockResolvedValue('ADMIN')
    annulla.execute.mockResolvedValue({
      trasmissione: riga({ stato: 'ANNULLATA' }),
      giaAnnullataPressoEnte: true,
    })
    const r = await controller.annullaTrasmissione('t1', 'B', REQ)
    expect(annulla.execute).toHaveBeenCalledWith({
      trasmissioneId: 't1',
      tenantId: 'B',
      ruolo: 'ADMIN',
    })
    expect(r).toMatchObject({ giaAnnullataPressoEnte: true, trasmissione: { stato: 'ANNULLATA' } })
  })

  it('DELETE trasmissioni/:id: un OPERATOR effettivo non annulla (solo ADMIN), prima dello use case', async () => {
    ruolo.ruoloEffettivo.mockResolvedValue('OPERATOR')
    await expect(controller.annullaTrasmissione('t1', 'B', REQ)).rejects.toBeInstanceOf(
      ForbiddenException
    )
    expect(annulla.execute).not.toHaveBeenCalled()
    // Lo stesso ruolo puo invece trasmettere.
    trasmetti.execute.mockResolvedValue({ trasmissione: riga(), sostituita: null })
    await expect(controller.trasmettiDati('f', 'B', 'u1', REQ, {})).resolves.toBeDefined()
  })

  it('un ruolo effettivo senza permessi blocca prima dello use case', async () => {
    ruolo.ruoloEffettivo.mockResolvedValue('VIEWER')
    await expect(controller.trasmettiDati('f', 'B', 'u1', REQ, {})).rejects.toBeInstanceOf(
      ForbiddenException
    )
    await expect(controller.annullaTrasmissione('t1', 'B', REQ)).rejects.toBeInstanceOf(
      ForbiddenException
    )
    expect(trasmetti.execute).not.toHaveBeenCalled()
    expect(annulla.execute).not.toHaveBeenCalled()
  })

  it('errori: regola di conflitto -> 409 con codice; non trovato -> 404; FIR bloccato -> 409', async () => {
    trasmetti.execute.mockRejectedValueOnce(
      DomainException.businessRuleViolation('TRASMISSIONE_GIA_PRESENTE', 'Già trasmesso.')
    )
    const e = await controller.trasmettiDati('f', 'B', 'u1', REQ, {}).catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse()).toMatchObject({
      codice: 'TRASMISSIONE_GIA_PRESENTE',
      message: 'Già trasmesso.',
    })

    trasmetti.execute.mockRejectedValueOnce(DomainException.notFound('FIR', 'f'))
    await expect(controller.trasmettiDati('f', 'B', 'u1', REQ, {})).rejects.toBeInstanceOf(
      NotFoundException
    )

    ruolo.ruoloEffettivo.mockResolvedValue('ADMIN')
    annulla.execute.mockRejectedValueOnce(new FirBloccatoAllInvioError('f', null))
    const b = await controller.annullaTrasmissione('t1', 'B', REQ).catch(x => x)
    expect(b.getResponse()).toMatchObject({ codice: FirBloccatoAllInvioError.CODICE })

    // Il rifiuto dello use case (difesa in profondita') e' un 403, non un 409.
    annulla.execute.mockRejectedValueOnce(
      DomainException.businessRuleViolation('TRASMISSIONE_ANNULLAMENTO_SOLO_ADMIN', 'Solo admin.')
    )
    await expect(controller.annullaTrasmissione('t1', 'B', REQ)).rejects.toBeInstanceOf(
      ForbiddenException
    )

    trasmetti.execute.mockRejectedValueOnce(
      DomainException.businessRuleViolation('TRASMISSIONE_IN_CORSO', 'In corso.')
    )
    const c = await controller.trasmettiDati('f', 'B', 'u1', REQ, {}).catch(x => x)
    expect(c.getResponse()).toMatchObject({ codice: 'TRASMISSIONE_IN_CORSO' })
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

  it('409 al client: il codice è in `error` e la domanda porta ciò che si conferma', async () => {
    const conferma = { principale: 'B', tentativi: ['t1'], nonVerificate: [], presenti: [] }
    trasmetti.execute.mockRejectedValueOnce(
      richiestaDiConferma('TRASMISSIONE_SEDE_DA_CONFERMARE', 'x', conferma)
    )
    expect(await corpo(controller.trasmettiDati('f', 'B', 'u1', REQ, {}))).toMatchObject({
      statusCode: 409,
      error: 'TRASMISSIONE_SEDE_DA_CONFERMARE',
      message: 'x',
      details: { conferma },
    })

    trasmetti.execute.mockRejectedValueOnce(
      DomainException.businessRuleViolation('TRASMISSIONE_GIA_PRESENTE', 'Già trasmesso.')
    )
    expect(await corpo(controller.trasmettiDati('f', 'B', 'u1', REQ, {}))).toMatchObject({
      error: 'TRASMISSIONE_GIA_PRESENTE',
    })
  })

  it('la conferma mostrata arriva allo use case; il vecchio booleano no', async () => {
    trasmetti.execute.mockResolvedValue({ trasmissione: riga(), sostituita: null })
    const sedeConfermata = { principale: 'B', tentativi: ['t1'], nonVerificate: [], presenti: [] }
    await controller.trasmettiDati('f', 'B', 'u1', REQ, { sedeConfermata })
    await controller.trasmettiDati('f', 'B', 'u1', REQ, { confermaSedePrincipale: true })
    expect(trasmetti.execute.mock.calls[0][0].confermaSede).toEqual(sedeConfermata)
    expect(trasmetti.execute.mock.calls[1][0].confermaSede).toBeUndefined()
  })

  it('errori dell’ente: 5xx, 423 e timeout diventano 503; un 4xx resta 4xx', async () => {
    for (const errore of [
      { status: 502, message: 'x' },
      { status: 423, message: 'x' },
      { code: 'ETIMEDOUT', message: 'x' },
      { code: 'ERR_NETWORK', message: 'Network Error' },
    ]) {
      trasmetti.execute.mockRejectedValueOnce(errore)
      await expect(controller.trasmettiDati('f', 'B', 'u1', REQ, {})).rejects.toBeInstanceOf(
        ServiceUnavailableException
      )
    }
    ruolo.ruoloEffettivo.mockResolvedValue('ADMIN')
    annulla.execute.mockRejectedValueOnce({ status: 400, message: 'no', problemDetail: 'motivo' })
    await expect(controller.annullaTrasmissione('t1', 'B', REQ)).rejects.toBeInstanceOf(
      BadRequestException
    )
  })
})
