import { BadRequestException, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { RentriUnitaLocaleService } from './rentri-unita-locale.service'
import { PrismaService } from '../persistence/prisma.service'

const VALID = 'OP1234ABC123456-RM1234'
const VALID_2 = 'OP5678DEF987654-TO5678'

function makeRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'ul-1',
    tenantId: 'tenant-1',
    numIscrSito: VALID,
    denominazione: 'Sede principale',
    principale: true,
    attiva: true,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  }
}

describe('RentriUnitaLocaleService', () => {
  let service: RentriUnitaLocaleService
  let db: {
    rentriUnitaLocale: {
      findMany: jest.Mock
      findFirst: jest.Mock
      count: jest.Mock
      update: jest.Mock
      updateMany: jest.Mock
      create: jest.Mock
      deleteMany: jest.Mock
    }
    registroRifiuti: { findMany: jest.Mock; deleteMany: jest.Mock }
    regolaConsorzio: { deleteMany: jest.Mock }
    wasteMovement: { findFirst: jest.Mock }
    registroProgressivoIniziale: { findFirst: jest.Mock }
    giacenzaIniziale: { findFirst: jest.Mock }
    $transaction: jest.Mock
  }
  let prisma: { db: typeof db }

  beforeEach(() => {
    db = {
      rentriUnitaLocale: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      registroRifiuti: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      regolaConsorzio: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      wasteMovement: { findFirst: jest.fn().mockResolvedValue(null) },
      registroProgressivoIniziale: { findFirst: jest.fn().mockResolvedValue(null) },
      giacenzaIniziale: { findFirst: jest.fn().mockResolvedValue(null) },
      // Default: esegue davvero la callback (transazione interattiva) o
      // l'array di promise (transazione batch), a seconda di come viene
      // chiamato — riflette il comportamento reale di Prisma quanto basta
      // per questi test.
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return arg(db)
        }
        return Promise.all(arg as Promise<unknown>[])
      }),
    }
    prisma = { db }
    service = new RentriUnitaLocaleService(prisma as unknown as PrismaService)
  })

  describe('listForTenant', () => {
    it('elenca le unità locali del tenant ordinando la principale per prima', async () => {
      db.rentriUnitaLocale.findMany.mockResolvedValue([makeRow()])

      const result = await service.listForTenant('tenant-1')

      expect(db.rentriUnitaLocale.findMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1' },
        orderBy: [{ principale: 'desc' }, { denominazione: 'asc' }],
      })
      expect(result).toEqual([
        expect.objectContaining({ id: 'ul-1', numIscrSito: VALID, principale: true }),
      ])
    })
  })

  describe('findById', () => {
    it('ritorna null se la sede non esiste o appartiene a un altro tenant (404, non 403)', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)

      const result = await service.findById('tenant-1', 'ul-di-un-altro-tenant')

      expect(db.rentriUnitaLocale.findFirst).toHaveBeenCalledWith({
        where: { id: 'ul-di-un-altro-tenant', tenantId: 'tenant-1' },
      })
      expect(result).toBeNull()
    })
  })

  describe('create', () => {
    it('rifiuta un numIscrSito fuori pattern', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(0)

      await expect(
        service.create('tenant-1', { numIscrSito: 'non-valido', denominazione: 'Sede X' })
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(db.rentriUnitaLocale.create).not.toHaveBeenCalled()
    })

    it('rifiuta una denominazione vuota', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(0)

      await expect(
        service.create('tenant-1', { numIscrSito: VALID, denominazione: '   ' })
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('la prima sede del tenant diventa principale automaticamente, anche se non richiesto', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(0)
      db.rentriUnitaLocale.create.mockResolvedValue(makeRow({ principale: true }))

      const result = await service.create('tenant-1', {
        numIscrSito: VALID,
        denominazione: 'Sede principale',
      })

      expect(result.principale).toBe(true)
      // Prima sede: nessun'altra da retrocedere, ma la creazione avviene
      // comunque dentro la transazione con principale forzato a true.
      expect(db.rentriUnitaLocale.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ tenantId: 'tenant-1', principale: true }),
      })
    })

    it('la seconda sede NON è principale di default (bisogna chiederlo esplicitamente)', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(1)
      db.rentriUnitaLocale.create.mockResolvedValue(
        makeRow({ id: 'ul-2', numIscrSito: VALID_2, principale: false })
      )

      const result = await service.create('tenant-1', {
        numIscrSito: VALID_2,
        denominazione: 'Sede secondaria',
      })

      expect(result.principale).toBe(false)
      expect(db.rentriUnitaLocale.updateMany).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ principale: false }),
      })
    })

    it('creare una sede come principale esplicita retrocede la precedente principale', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(1)
      db.rentriUnitaLocale.create.mockResolvedValue(
        makeRow({ id: 'ul-2', numIscrSito: VALID_2, principale: true })
      )

      await service.create('tenant-1', {
        numIscrSito: VALID_2,
        denominazione: 'Nuova sede principale',
        principale: true,
      })

      expect(db.rentriUnitaLocale.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', principale: true },
        data: { principale: false },
      })
    })

    it('un numIscrSito duplicato per lo stesso tenant diventa 400 (P2002 mappato)', async () => {
      db.rentriUnitaLocale.count.mockResolvedValue(1)
      const p2002 = new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '5.22.0',
      })
      db.rentriUnitaLocale.create.mockRejectedValue(p2002)

      await expect(
        service.create('tenant-1', { numIscrSito: VALID, denominazione: 'Sede duplicata' })
      ).rejects.toBeInstanceOf(BadRequestException)
    })
  })

  describe('update', () => {
    it('404 se la sede non esiste o appartiene a un altro tenant', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)

      await expect(
        service.update('tenant-1', 'non-esiste', { denominazione: 'Nuovo nome' })
      ).rejects.toBeInstanceOf(NotFoundException)
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('aggiorna denominazione e stato di attività', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow())
      db.rentriUnitaLocale.update.mockResolvedValue(
        makeRow({ denominazione: 'Nuovo nome', attiva: false })
      )

      const result = await service.update('tenant-1', 'ul-1', {
        denominazione: 'Nuovo nome',
        attiva: false,
      })

      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-1' },
        data: { denominazione: 'Nuovo nome', attiva: false, statoEnte: null },
      })
      expect(result.denominazione).toBe('Nuovo nome')
      expect(result.attiva).toBe(false)
    })
  })

  describe('update — anagrafica della sede (F2-8)', () => {
    beforeEach(() => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow())
      db.rentriUnitaLocale.update.mockResolvedValue(makeRow())
    })

    it('update: salva indirizzo, civico, CAP, comune, provincia maiuscola e addetti', async () => {
      db.rentriUnitaLocale.update.mockResolvedValue(
        makeRow({
          indirizzo: 'Via Roma',
          civico: '12/A',
          cap: '20121',
          comune: 'Milano',
          provincia: 'MI',
          numeroAddetti: 7,
          progressivoMud: 1,
        })
      )

      const result = await service.update('tenant-1', 'ul-1', {
        indirizzo: '  Via Roma ',
        civico: ' 12/A ',
        cap: '20121',
        comune: ' Milano ',
        provincia: 'mi',
        numeroAddetti: 7,
      })

      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-1' },
        data: {
          indirizzo: 'Via Roma',
          civico: '12/A',
          cap: '20121',
          comune: 'Milano',
          provincia: 'MI',
          numeroAddetti: 7,
        },
      })
      expect(result).toMatchObject({
        indirizzo: 'Via Roma',
        civico: '12/A',
        cap: '20121',
        comune: 'Milano',
        provincia: 'MI',
        numeroAddetti: 7,
        progressivoMud: 1,
      })
    })

    it('update: stringa vuota diventa null', async () => {
      await service.update('tenant-1', 'ul-1', {
        indirizzo: '   ',
        civico: '',
        cap: '',
        comune: ' ',
        provincia: '',
        numeroAddetti: null,
      })

      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-1' },
        data: {
          indirizzo: null,
          civico: null,
          cap: null,
          comune: null,
          provincia: null,
          numeroAddetti: null,
        },
      })
    })

    it('update: CAP non di 5 cifre → 400', async () => {
      await expect(service.update('tenant-1', 'ul-1', { cap: '2012' })).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(service.update('tenant-1', 'ul-1', { cap: '2012A' })).rejects.toBeInstanceOf(
        BadRequestException
      )
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('update: provincia non di 2 lettere → 400', async () => {
      await expect(service.update('tenant-1', 'ul-1', { provincia: 'MIL' })).rejects.toBeInstanceOf(
        BadRequestException
      )
      await expect(service.update('tenant-1', 'ul-1', { provincia: 'M1' })).rejects.toBeInstanceOf(
        BadRequestException
      )
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('update: addetti negativi → 400', async () => {
      await expect(
        service.update('tenant-1', 'ul-1', { numeroAddetti: -1 })
      ).rejects.toBeInstanceOf(BadRequestException)
      await expect(
        service.update('tenant-1', 'ul-1', { numeroAddetti: 1.5 })
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('update: progressivoMud non è fra i campi aggiornabili', async () => {
      await service.update('tenant-1', 'ul-1', {
        denominazione: 'Nuovo nome',
        progressivoMud: 9,
      } as never)

      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-1' },
        data: { denominazione: 'Nuovo nome' },
      })
    })
  })

  describe('setPrincipale', () => {
    it('404 se la sede non esiste o appartiene a un altro tenant', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)

      await expect(service.setPrincipale('tenant-1', 'non-esiste')).rejects.toBeInstanceOf(
        NotFoundException
      )
    })

    it('è idempotente se la sede è già principale (nessuna scrittura)', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ principale: true }))

      const result = await service.setPrincipale('tenant-1', 'ul-1')

      expect(result.principale).toBe(true)
      expect(db.rentriUnitaLocale.updateMany).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('retrocede la principale attuale e promuove quella scelta', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.rentriUnitaLocale.update.mockResolvedValue(makeRow({ id: 'ul-2', principale: true }))

      const result = await service.setPrincipale('tenant-1', 'ul-2')

      expect(db.rentriUnitaLocale.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', principale: true },
        data: { principale: false },
      })
      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-2' },
        data: { principale: true },
      })
      expect(result.principale).toBe(true)
    })
  })

  describe('sede principale e cessazione', () => {
    it('la principale non si segna cessata finché c’è un’altra sede attiva', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow())
      db.rentriUnitaLocale.count.mockResolvedValue(1)

      await expect(service.update('tenant-1', 'ul-1', { attiva: false })).rejects.toThrow(
        'Scegli prima un’altra sede principale'
      )
      expect(db.rentriUnitaLocale.count).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', attiva: true, id: { not: 'ul-1' } },
      })
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
    })

    it('l’unica sede attiva si può segnare cessata', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow())
      db.rentriUnitaLocale.count.mockResolvedValue(0)
      db.rentriUnitaLocale.update.mockResolvedValue(makeRow({ attiva: false }))

      await expect(service.update('tenant-1', 'ul-1', { attiva: false })).resolves.toEqual(
        expect.objectContaining({ attiva: false })
      )
    })

    it('una sede cessata non diventa principale', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(
        makeRow({ id: 'ul-2', principale: false, attiva: false })
      )

      await expect(service.setPrincipale('tenant-1', 'ul-2')).rejects.toBeInstanceOf(
        BadRequestException
      )
      expect(db.rentriUnitaLocale.updateMany).not.toHaveBeenCalled()
    })
  })

  describe('upsertFromRentri (R4 Task 3 — popolamento automatico da anagrafiche)', () => {
    const NUM_ISCR_SITO_REALE = 'MI00001234-001' // formato ANAGRAFICHE reale, NON conforme a NUM_ISCR_SITO_PATTERN

    it('accetta un num_iscr_sito che NON rispetta il pattern di formulari.yaml (fonte fidata: l’ente)', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)
      db.rentriUnitaLocale.count.mockResolvedValue(0)
      db.rentriUnitaLocale.create.mockResolvedValue(
        makeRow({ numIscrSito: NUM_ISCR_SITO_REALE, principale: true })
      )

      const risultato = await service.upsertFromRentri('tenant-1', [
        { numIscrSito: NUM_ISCR_SITO_REALE, denominazione: 'Sede legale - Milano', attiva: true },
      ])

      expect(risultato).toHaveLength(1)
      expect(db.rentriUnitaLocale.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          numIscrSito: NUM_ISCR_SITO_REALE,
          principale: true,
        }),
      })
    })

    it('crea una nuova riga per un numIscrSito non ancora noto, la prima diventa principale', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)
      db.rentriUnitaLocale.count.mockResolvedValue(0)
      db.rentriUnitaLocale.create.mockResolvedValue(makeRow({ principale: true }))

      await service.upsertFromRentri('tenant-1', [
        { numIscrSito: VALID, denominazione: 'Sede principale', attiva: true },
      ])

      expect(db.rentriUnitaLocale.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          numIscrSito: VALID,
          denominazione: 'Sede principale',
          principale: true,
          attiva: true,
        },
      })
    })

    it('aggiorna denominazione/attiva di una riga già nota, SENZA toccare il flag principale', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ principale: true }))
      db.rentriUnitaLocale.update.mockResolvedValue(
        makeRow({ denominazione: 'Nuovo nome ente', attiva: false, principale: true })
      )

      const risultato = await service.upsertFromRentri('tenant-1', [
        { numIscrSito: VALID, denominazione: 'Nuovo nome ente', attiva: false },
      ])

      expect(db.rentriUnitaLocale.update).toHaveBeenCalledWith({
        where: { id: 'ul-1' },
        data: { denominazione: 'Nuovo nome ente', attiva: false },
      })
      expect(db.rentriUnitaLocale.create).not.toHaveBeenCalled()
      expect(risultato[0].principale).toBe(true)
    })

    it('un primo sito cessato non diventa principale', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)
      db.rentriUnitaLocale.count.mockResolvedValue(0)
      db.rentriUnitaLocale.create.mockResolvedValue(makeRow({ principale: false, attiva: false }))

      await service.upsertFromRentri('tenant-1', [
        { numIscrSito: VALID, denominazione: 'Sede chiusa', attiva: false },
      ])

      expect(db.rentriUnitaLocale.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ principale: false, attiva: false }),
      })
      expect(db.rentriUnitaLocale.updateMany).not.toHaveBeenCalled()
    })

    it('non cancella mai righe: un elenco vuoto non tocca le sedi già presenti', async () => {
      const risultato = await service.upsertFromRentri('tenant-1', [])

      expect(risultato).toEqual([])
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.update).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.create).not.toHaveBeenCalled()
    })
  })

  describe('chi è la sede principale (scelta mai spostata da sola)', () => {
    type Riga = ReturnType<typeof makeRow> & Record<string, unknown>
    let righe: Riga[]
    const combacia = (r: Riga, where: Record<string, unknown>) =>
      Object.entries(where).every(([k, v]) => k === 'tenantId' || r[k] === v)
    const principali = () => righe.filter(r => r.principale).map(r => r.numIscrSito)
    const sito = (numIscrSito: string, attiva: boolean) => ({
      numIscrSito,
      denominazione: numIscrSito,
      attiva,
    })

    beforeEach(() => {
      righe = []
      const t = db.rentriUnitaLocale
      t.findFirst.mockImplementation(
        async ({ where }) => righe.find(r => combacia(r, where)) ?? null
      )
      t.count.mockImplementation(async ({ where }) => righe.filter(r => combacia(r, where)).length)
      t.create.mockImplementation(async ({ data }) => {
        const riga = makeRow({ id: `ul-${righe.length + 1}`, ...data }) as Riga
        righe.push(riga)
        return riga
      })
      t.update.mockImplementation(async ({ where, data }) =>
        Object.assign(righe.find(r => r.id === where.id) as Riga, data)
      )
      t.updateMany.mockImplementation(async ({ where, data }) => {
        righe.filter(r => combacia(r, where)).forEach(r => Object.assign(r, data))
      })
    })

    it('sync: con la principale cessata un sito nuovo attivo non le toglie il ruolo', async () => {
      await service.upsertFromRentri('tenant-1', [sito(VALID, true)])
      await service.upsertFromRentri('tenant-1', [sito(VALID, false), sito(VALID_2, true)])

      expect(principali()).toEqual([VALID])
    })

    it('sync: un sito unico arrivato non attivo diventa principale quando torna attivo', async () => {
      await service.upsertFromRentri('tenant-1', [sito(VALID, false)])
      expect(principali()).toEqual([])

      await service.upsertFromRentri('tenant-1', [sito(VALID, true)])

      expect(principali()).toEqual([VALID])
    })

    it('sync: primo sito cessato e secondo attivo nello stesso giro, principale il secondo', async () => {
      await service.upsertFromRentri('tenant-1', [sito(VALID, false), sito(VALID_2, true)])

      expect(principali()).toEqual([VALID_2])
    })

    it('create: con la principale cessata e altre sedi attive la nuova non diventa principale', async () => {
      righe.push(
        makeRow({ id: 'a', principale: true, attiva: false }) as Riga,
        makeRow({ id: 'b', numIscrSito: VALID_2, principale: false }) as Riga
      )

      const nuova = await service.create('tenant-1', {
        numIscrSito: 'OP9999ABC999999-MI9999',
        denominazione: 'Terza',
      })

      expect(nuova.principale).toBe(false)
    })

    it('create: senza altre sedi attive la nuova diventa principale', async () => {
      righe.push(makeRow({ id: 'a', principale: true, attiva: false }) as Riga)

      await service.create('tenant-1', { numIscrSito: VALID_2, denominazione: 'Nuova' })

      expect(principali()).toEqual([VALID_2])
    })
  })

  describe('remove', () => {
    it('404 se la sede non esiste o appartiene a un altro tenant', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(null)

      await expect(service.remove('tenant-1', 'non-esiste')).rejects.toBeInstanceOf(
        NotFoundException
      )
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
    })

    it('rifiuta la cancellazione della sede principale se esistono altre sedi', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ principale: true }))
      db.rentriUnitaLocale.count.mockResolvedValue(2)

      await expect(service.remove('tenant-1', 'ul-1')).rejects.toBeInstanceOf(BadRequestException)
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
    })

    it('permette la cancellazione della sede principale se è l’unica del tenant', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ principale: true }))
      db.rentriUnitaLocale.count.mockResolvedValue(1)
      db.rentriUnitaLocale.deleteMany.mockResolvedValue({ count: 1 })

      await service.remove('tenant-1', 'ul-1')

      expect(db.rentriUnitaLocale.deleteMany).toHaveBeenCalledWith({
        where: { id: 'ul-1', tenantId: 'tenant-1' },
      })
    })

    it('registro vuoto con regola consorzio collegata: la regola si cancella prima del registro (niente P2003)', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.rentriUnitaLocale.deleteMany.mockResolvedValue({ count: 1 })

      await service.remove('tenant-1', 'ul-2')

      expect(db.regolaConsorzio.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', registroId: { in: ['reg-2'] } },
      })
      expect(db.regolaConsorzio.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        db.registroRifiuti.deleteMany.mock.invocationCallOrder[0]
      )
    })

    it('rimuove una sede non principale senza controlli aggiuntivi', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.rentriUnitaLocale.deleteMany.mockResolvedValue({ count: 1 })

      await service.remove('tenant-1', 'ul-2')

      expect(db.rentriUnitaLocale.count).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.deleteMany).toHaveBeenCalledWith({
        where: { id: 'ul-2', tenantId: 'tenant-1' },
      })
    })

    const MESSAGGIO =
      'La sede ha un registro con movimenti, progressivo iniziale o giacenze iniziali: disattivala invece di eliminarla.'

    it('rentri-unita-locale remove: sede con registro con movimenti → BadRequest col messaggio esatto', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.wasteMovement.findFirst.mockResolvedValue({ id: 'mov-1' })

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe(MESSAGGIO)
      expect(db.registroRifiuti.deleteMany).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
    })

    it('rentri-unita-locale remove: sede con progressivo iniziale ma senza movimenti → rifiutata', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.registroProgressivoIniziale.findFirst.mockResolvedValue({ id: 'pi-1' })

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe(MESSAGGIO)
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
    })

    it('rentri-unita-locale remove: sede con una giacenza iniziale ma senza movimenti → rifiutata', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.giacenzaIniziale.findFirst.mockResolvedValue({ id: 'gi-1' })

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe(MESSAGGIO)
      expect(db.giacenzaIniziale.findFirst).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', registroId: { in: ['reg-2'] } },
        select: { id: true },
      })
      expect(db.registroRifiuti.deleteMany).not.toHaveBeenCalled()
      expect(db.rentriUnitaLocale.deleteMany).not.toHaveBeenCalled()
    })

    it('rentri-unita-locale remove: sede con registro vuoto → cancella registro e sede nella stessa transazione', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])

      await service.remove('tenant-1', 'ul-2')

      expect(db.$transaction).toHaveBeenCalledTimes(1)
      expect(db.registroRifiuti.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', id: { in: ['reg-2'] } },
      })
      expect(db.rentriUnitaLocale.deleteMany).toHaveBeenCalledWith({
        where: { id: 'ul-2', tenantId: 'tenant-1' },
      })
      expect(db.registroRifiuti.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        db.rentriUnitaLocale.deleteMany.mock.invocationCallOrder[0]
      )
    })

    it('P2003 anche se al controllo la sede non aveva registro (creato subito dopo): stesso BadRequest, non un 500', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([])
      db.rentriUnitaLocale.deleteMany.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'x' })
      )

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe(MESSAGGIO)
    })

    it('P2003 su un vincolo dei dati di pesa: messaggio dedicato', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.registroRifiuti.deleteMany.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', {
          code: 'P2003',
          clientVersion: 'x',
          meta: { constraint: 'accessi_pesa_registro_fkey' },
        })
      )

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe('La sede ha dati di pesa: non si può eliminare.')
    })

    it('P2003 su una regola consorzio creata in parallelo: messaggio dedicato, non «registro con movimenti»', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.registroRifiuti.deleteMany.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', {
          code: 'P2003',
          clientVersion: 'x',
          meta: { constraint: 'regole_consorzio_registro_fkey' },
        })
      )

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toMatch(/regola consorzio/)
      expect(errore.message).not.toBe(MESSAGGIO)
    })

    it('una registrazione concorrente nel registro appena svuotato (chiave esterna) dà lo stesso BadRequest', async () => {
      db.rentriUnitaLocale.findFirst.mockResolvedValue(makeRow({ id: 'ul-2', principale: false }))
      db.registroRifiuti.findMany.mockResolvedValue([{ id: 'reg-2' }])
      db.registroRifiuti.deleteMany.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('fk', { code: 'P2003', clientVersion: 'x' })
      )

      const errore = await service.remove('tenant-1', 'ul-2').catch(e => e)

      expect(errore).toBeInstanceOf(BadRequestException)
      expect(errore.message).toBe(MESSAGGIO)
    })
  })
})
