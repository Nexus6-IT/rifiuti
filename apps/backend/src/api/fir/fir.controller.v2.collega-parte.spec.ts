import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common'
import { CollegaParteRegistroDto, FIRControllerV2 } from './fir.controller.v2'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { Result } from '../../core/application/result'
import { FIRResponseDto } from './dtos/fir-response.dto'

const ruoli = (ruolo: string) => ({ ruoloEffettivo: jest.fn().mockResolvedValue(ruolo) }) as any
const FIR_ID = '11111111-1111-4111-8111-111111111111'
const ANAG_ID = '22222222-2222-4222-8222-222222222222'

/**
 * `POST /fir/:id/collega-parte` e `GET /fir/:id/parti/:ruolo/candidati`: ruolo effettivo
 * nell'azienda selezionata (non quella del token), abbonamento, nessuna scrittura per un VIEWER.
 */
describe('FIRControllerV2 - collega parte all anagrafica', () => {
  const richiesta = (role: string) => ({
    tenantId: 'B',
    user: { id: 'user-1', email: 'c@example.com', tenantId: 'A', role },
  })

  let repo: { leggiCandidati: jest.Mock; collegaParte: jest.Mock }
  let dettaglio: { execute: jest.Mock }
  let enforcement: { assertNotSuspended: jest.Mock }

  const controller = (membership = ruoli('OPERATOR')) =>
    new FIRControllerV2(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      dettaglio as any,
      {} as any,
      enforcement as any,
      membership,
      {} as any,
      {} as any,
      {} as any,
      repo as any
    )

  beforeEach(() => {
    jest.spyOn(FIRResponseDto, 'fromDomain').mockImplementation((fir: any) => fir)
    repo = {
      leggiCandidati: jest.fn(),
      collegaParte: jest.fn().mockResolvedValue({ versione: 4 }),
    }
    dettaglio = { execute: jest.fn().mockResolvedValue(Result.ok({ id: FIR_ID })) }
    enforcement = { assertNotSuspended: jest.fn().mockResolvedValue(undefined) }
  })

  afterEach(() => jest.restoreAllMocks())

  it('le due rotte richiedono un ruolo operativo', () => {
    for (const nome of ['collegaParte', 'candidatiParte'] as const) {
      expect(Reflect.getMetadata(ROLES_KEY, FIRControllerV2.prototype[nome])).toEqual([
        'SUPER_ADMIN',
        'ADMIN',
        'OPERATOR',
      ])
    }
  })

  it("collega usando l'azienda selezionata e l utente, e restituisce il FIR riletto", async () => {
    const r = await controller().collegaParte(
      FIR_ID,
      { ruolo: 'PRODUTTORE', registroId: ANAG_ID },
      richiesta('OPERATOR') as any
    )
    expect(repo.collegaParte).toHaveBeenCalledWith(
      {
        tenantId: 'B',
        firId: FIR_ID,
        ruolo: 'PRODUTTORE',
        registroId: ANAG_ID,
        userId: 'user-1',
      },
      expect.any(Function)
    )
    expect(enforcement.assertNotSuspended).toHaveBeenCalledWith('B')
    expect(r).toEqual({ id: FIR_ID })
  })

  it('un VIEWER nell azienda selezionata: 403 e nessuna scrittura', async () => {
    const c = controller(ruoli('VIEWER'))
    await expect(
      c.collegaParte(
        FIR_ID,
        { ruolo: 'PRODUTTORE', registroId: ANAG_ID },
        richiesta('ADMIN') as any
      )
    ).rejects.toBeInstanceOf(ForbiddenException)
    await expect(
      c.candidatiParte(FIR_ID, 'PRODUTTORE', richiesta('ADMIN') as any)
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(repo.collegaParte).not.toHaveBeenCalled()
    expect(repo.leggiCandidati).not.toHaveBeenCalled()
  })

  it('abbonamento sospeso: nessuna scrittura', async () => {
    enforcement.assertNotSuspended.mockRejectedValue(new ForbiddenException('sospeso'))
    await expect(
      controller().collegaParte(
        FIR_ID,
        { ruolo: 'PRODUTTORE', registroId: ANAG_ID },
        richiesta('OPERATOR') as any
      )
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(repo.collegaParte).not.toHaveBeenCalled()
  })

  it('candidati: ruolo sconosciuto -> 400', async () => {
    await expect(
      controller().candidatiParte(FIR_ID, 'CLIENTE', richiesta('OPERATOR') as any)
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  describe('CollegaParteRegistroDto', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    })
    const valida = (body: unknown) =>
      pipe.transform(body, { type: 'body', metatype: CollegaParteRegistroDto })

    it('accetta ruolo e id validi', async () => {
      await expect(valida({ ruolo: 'DESTINATARIO', registroId: ANAG_ID })).resolves.toBeTruthy()
    })

    it.each([
      { ruolo: 'CLIENTE', registroId: ANAG_ID },
      { ruolo: 'PRODUTTORE', registroId: 'non-un-uuid' },
      { ruolo: 'PRODUTTORE' },
      { ruolo: 'PRODUTTORE', registroId: ANAG_ID, producerId: 'x' },
    ])('rifiuta %p', async body => {
      await expect(valida(body)).rejects.toBeInstanceOf(BadRequestException)
    })
  })
})
