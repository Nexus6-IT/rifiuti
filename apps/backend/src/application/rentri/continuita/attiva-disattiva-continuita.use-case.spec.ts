import { BadRequestException, ConflictException } from '@nestjs/common'
import { AttivaContinuitaUseCase } from './attiva-continuita.use-case'
import { DisattivaContinuitaUseCase } from './disattiva-continuita.use-case'
import { ContinuitaGiaAttivaError, ContinuitaNonAttivaError } from './continuita-errori'
import { SERVIZI_RENTRI } from '../../../domain/rentri/continuita/codici'
import type { StatoEnte, ServizioRentri } from '../../../domain/rentri/continuita/codici'

const TENANT = '11111111-1111-4111-8111-111111111111'
const UTENTE = '33333333-3333-4333-8333-333333333333'

const DAL = new Date('2026-12-09T08:05:00Z')

function stati(base: StatoEnte, eccezioni: Partial<Record<ServizioRentri, StatoEnte>> = {}) {
  return Object.fromEntries(SERVIZI_RENTRI.map(s => [s, { stato: eccezioni[s] ?? base, dal: DAL }]))
}

describe('Attiva / disattiva la continuita (K6)', () => {
  let repo: { apri: jest.Mock; chiudi: jest.Mock }
  let cache: { invalida: jest.Mock }
  let lettore: { leggiTutti: jest.Mock }
  let elenco: { execute: jest.Mock }
  let attiva: AttivaContinuitaUseCase
  let disattiva: DisattivaContinuitaUseCase

  beforeEach(() => {
    repo = {
      apri: jest.fn().mockImplementation(async (_t, d) => ({ id: 'p1', motivoApertura: d.motivo })),
      chiudi: jest.fn().mockResolvedValue({ id: 'p1' }),
    }
    cache = { invalida: jest.fn() }
    lettore = { leggiTutti: jest.fn().mockResolvedValue(stati('SCONOSCIUTO')) }
    attiva = new AttivaContinuitaUseCase(repo as never, lettore as never, cache as never)
    elenco = { execute: jest.fn().mockResolvedValue({ nate: 0 }) }
    disattiva = new DisattivaContinuitaUseCase(repo as never, cache as never, elenco as never)
  })

  describe('attiva', () => {
    it('FORMULARI non disponibile: motivo facoltativo, ripiego veritiero con servizio, stato e ora', async () => {
      lettore.leggiTutti.mockResolvedValue(stati('OPERATIVO', { FORMULARI: 'NON_DISPONIBILE' }))
      const p = await attiva.execute({ tenantId: TENANT, userId: UTENTE })
      expect(p.motivoApertura).toMatch(
        /^Servizio FORMULARI non disponibile secondo le verifiche di WasteFlow dalle \d\d:\d\d$/
      )
      expect(repo.apri).toHaveBeenCalledWith(
        TENANT,
        expect.objectContaining({
          apertoDa: UTENTE,
          statoEnte: expect.objectContaining({
            FORMULARI: 'NON_DISPONIBILE',
            CA_RENTRI: 'OPERATIVO',
          }),
        })
      )
    })

    it('CA_RENTRI non disponibile (FORMULARI operativo): motivo facoltativo, il ripiego cita CA_RENTRI', async () => {
      lettore.leggiTutti.mockResolvedValue(stati('OPERATIVO', { CA_RENTRI: 'NON_DISPONIBILE' }))
      const p = await attiva.execute({ tenantId: TENANT, userId: UTENTE })
      expect(p.motivoApertura).toContain('Servizio CA_RENTRI non disponibile')
      expect(p.motivoApertura).not.toContain('FORMULARI')
    })

    it('entrambi non disponibili: il ripiego li cita tutti e due', async () => {
      lettore.leggiTutti.mockResolvedValue(
        stati('OPERATIVO', { FORMULARI: 'NON_DISPONIBILE', CA_RENTRI: 'NON_DISPONIBILE' })
      )
      const p = await attiva.execute({ tenantId: TENANT, userId: UTENTE })
      expect(p.motivoApertura).toContain('FORMULARI')
      expect(p.motivoApertura).toContain('CA_RENTRI')
    })

    it.each(['OPERATIVO', 'LENTO', 'IN_RIPRESA', 'SCONOSCIUTO'] as const)(
      'con tutto %s il motivo e obbligatorio (400, nulla scritto)',
      async stato => {
        lettore.leggiTutti.mockResolvedValue(stati(stato))
        await expect(attiva.execute({ tenantId: TENANT, userId: UTENTE })).rejects.toMatchObject({
          response: expect.objectContaining({ error: 'MOTIVO_CONTINUITA_OBBLIGATORIO' }),
        })
        await expect(
          attiva.execute({ tenantId: TENANT, userId: UTENTE, motivo: '   ' })
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(repo.apri).not.toHaveBeenCalled()
        expect(cache.invalida).not.toHaveBeenCalled()
      }
    )

    it('stato illeggibile: motivo obbligatorio, e con il motivo accende', async () => {
      lettore.leggiTutti.mockRejectedValue(new Error('redis giu'))
      await expect(attiva.execute({ tenantId: TENANT, userId: UTENTE })).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(
        attiva.execute({ tenantId: TENANT, userId: UTENTE, motivo: 'comunicazione ente' })
      ).resolves.toBeDefined()
    })

    it('un servizio non critico non disponibile (anagrafiche) non esonera dal motivo', async () => {
      lettore.leggiTutti.mockResolvedValue(stati('OPERATIVO', { ANAGRAFICHE: 'NON_DISPONIBILE' }))
      await expect(attiva.execute({ tenantId: TENANT, userId: UTENTE })).rejects.toBeInstanceOf(
        BadRequestException
      )
    })

    it('con il motivo accende, lo salva ripulito e invalida la cache', async () => {
      lettore.leggiTutti.mockResolvedValue(stati('OPERATIVO'))
      await attiva.execute({
        tenantId: TENANT,
        userId: UTENTE,
        motivo: '  Comunicazione ufficiale dell ente  ',
      })
      expect(repo.apri).toHaveBeenCalledWith(
        TENANT,
        expect.objectContaining({ motivo: 'Comunicazione ufficiale dell ente' })
      )
      expect(cache.invalida).toHaveBeenCalledWith(TENANT)
    })

    it('doppia attivazione: 409 CONTINUITA_GIA_ATTIVA, e la cache si invalida comunque', async () => {
      lettore.leggiTutti.mockResolvedValue(stati('NON_DISPONIBILE'))
      repo.apri.mockRejectedValue(new ContinuitaGiaAttivaError())
      const err = await attiva.execute({ tenantId: TENANT, userId: UTENTE }).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.getResponse()).toMatchObject({ error: 'CONTINUITA_GIA_ATTIVA' })
      expect(cache.invalida).toHaveBeenCalledWith(TENANT)
    })
  })

  describe('disattiva', () => {
    it('chiude il periodo, salva il motivo e invalida la cache', async () => {
      await disattiva.execute({ tenantId: TENANT, userId: UTENTE, motivo: ' ente tornato ' })
      expect(repo.chiudi).toHaveBeenCalledWith(TENANT, { chiusoDa: UTENTE, motivo: 'ente tornato' })
      expect(cache.invalida).toHaveBeenCalledWith(TENANT)
    })

    it('il motivo di chiusura e facoltativo', async () => {
      await disattiva.execute({ tenantId: TENANT, userId: UTENTE })
      expect(repo.chiudi).toHaveBeenCalledWith(TENANT, { chiusoDa: UTENTE, motivo: null })
    })

    it('alla chiusura costruisce l elenco di riallineamento del periodo chiuso', async () => {
      await disattiva.execute({ tenantId: TENANT, userId: UTENTE })
      expect(elenco.execute).toHaveBeenCalledWith({ tenantId: TENANT, periodoId: 'p1' })
    })

    it('se l elenco non si costruisce la chiusura resta valida (si ricostruisce dopo)', async () => {
      elenco.execute.mockRejectedValue(new Error('database giu'))
      await expect(disattiva.execute({ tenantId: TENANT, userId: UTENTE })).resolves.toEqual({
        id: 'p1',
      })
      expect(cache.invalida).toHaveBeenCalledWith(TENANT)
    })

    it('senza periodo aperto non costruisce nessun elenco', async () => {
      repo.chiudi.mockRejectedValue(new ContinuitaNonAttivaError())
      await disattiva.execute({ tenantId: TENANT, userId: UTENTE }).catch(() => undefined)
      expect(elenco.execute).not.toHaveBeenCalled()
    })

    it('senza periodo aperto: 409 CONTINUITA_NON_ATTIVA', async () => {
      repo.chiudi.mockRejectedValue(new ContinuitaNonAttivaError())
      const err = await disattiva.execute({ tenantId: TENANT, userId: UTENTE }).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.getResponse()).toMatchObject({ error: 'CONTINUITA_NON_ATTIVA' })
      expect(cache.invalida).toHaveBeenCalledWith(TENANT)
    })
  })
})
