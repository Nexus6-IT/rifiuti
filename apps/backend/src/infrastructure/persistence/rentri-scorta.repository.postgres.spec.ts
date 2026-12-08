import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { RentriScortaRepository } from './rentri-scorta.repository'

import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
/**
 * Consumo concorrente della scorta, contro un **Postgres reale**.
 *
 * PERCHE' QUESTO TEST ESISTE, oltre a quello con il doppio in memoria.
 * L'atomicita' di `consumaProssimoDisponibile` era gia' provata con un finto
 * che riproduce la semantica di Postgres. Quel test dimostra l'ALGORITMO —
 * scegliere e prenotare senza cedere il controllo nel mezzo — ma non l'SQL:
 * se `FOR UPDATE SKIP LOCKED` fosse scritto male, mancasse, o la sotto-query
 * selezionasse la riga sbagliata, il finto continuerebbe a passare. Qui il
 * lock lo prende il database vero.
 *
 * E' lo stesso motivo per cui in questo progetto esiste
 * `fir-prisma.repository.postgres.spec.ts`: un controllo applicativo si
 * aggira, un vincolo del database no.
 *
 * Gira solo nel gate di integrazione (job «Test integrazione (PostgreSQL
 * reale)»), dove un Postgres e' in ascolto.
 */
describe('RentriScortaRepository — consumo concorrente su Postgres reale', () => {
  let prisma: PrismaClient
  let repo: RentriScortaRepository
  let tenantId: string

  const NUM_ISCR_SITO = 'OP9999ZZZ999999-ZZ9999'
  const CODICE_BLOCCO = 'BLK-CONCORRENZA'

  beforeAll(async () => {
    prisma = new PrismaClient()
    await prisma.$connect()
    repo = new RentriScortaRepository(prisma as never)

    const tenant = await prisma.tenant.create({
      data: {
        partitaIva: partitaIvaUnica(),
        ragioneSociale: 'Scorta Concorrenza Test SRL',
        country: 'IT',
      },
    })
    tenantId = tenant.id
  })

  afterAll(async () => {
    // Con un id `undefined` (beforeAll fallito) Prisma toglie il filtro e deleteMany
    // cancellerebbe l'intera tabella: senza id non si cancella nulla.
    if (tenantId) {
      await prisma.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(prisma, tenantId).catch(() => undefined)
    }
    await prisma.$disconnect()
  })

  beforeEach(async () => {
    if (tenantId) await prisma.rentriNumeroVidimato.deleteMany({ where: { tenantId } })
  })

  /** Popola la scorta con `quantita` numeri DISPONIBILI consecutivi. */
  async function popolaScorta(quantita: number): Promise<void> {
    for (let progressivo = 1; progressivo <= quantita; progressivo++) {
      await repo.inserisciDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        codiceBlocco: CODICE_BLOCCO,
        progressivo,
        numeroFir: `TSTB${String(progressivo).padStart(5, '0')}XY`,
        qrCodeBytes: Buffer.from(`qr-${progressivo}`).toString('base64'),
        dataVidimazione: new Date(),
      })
    }
  }

  it('due consumi simultanei non ricevono mai lo stesso numero', async () => {
    await popolaScorta(2)

    const [primo, secondo] = await Promise.all([
      repo.consumaProssimoDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        firId: randomUUID(),
      }),
      repo.consumaProssimoDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        firId: randomUUID(),
      }),
    ])

    expect(primo).not.toBeNull()
    expect(secondo).not.toBeNull()
    expect(primo?.numeroFir).not.toBe(secondo?.numeroFir)
    expect(primo?.progressivo).not.toBe(secondo?.progressivo)
  })

  it('con dieci consumi simultanei su otto numeri, nessun numero esce due volte', async () => {
    await popolaScorta(8)

    const esiti = await Promise.all(
      Array.from({ length: 10 }, () =>
        repo.consumaProssimoDisponibile(tenantId, {
          numIscrSito: NUM_ISCR_SITO,
          firId: randomUUID(),
        })
      )
    )

    const assegnati = esiti.filter(e => e !== null).map(e => e!.numeroFir)
    // Otto numeri disponibili, dieci richieste: otto servite, due a vuoto —
    // e soprattutto nessun duplicato.
    expect(assegnati).toHaveLength(8)
    expect(new Set(assegnati).size).toBe(8)
  })

  it('a scorta esaurita restituisce null invece di riassegnare un numero gia usato', async () => {
    await popolaScorta(1)

    await repo.consumaProssimoDisponibile(tenantId, {
      numIscrSito: NUM_ISCR_SITO,
      firId: randomUUID(),
    })
    const secondo = await repo.consumaProssimoDisponibile(tenantId, {
      numIscrSito: NUM_ISCR_SITO,
      firId: randomUUID(),
    })

    expect(secondo).toBeNull()
  })

  describe('inserisciSeAssente e massimoProgressivo (recupero dopo un esito incerto)', () => {
    const nuovo = (progressivo: number, extra: Record<string, unknown> = {}) => ({
      numIscrSito: NUM_ISCR_SITO,
      codiceBlocco: CODICE_BLOCCO,
      progressivo,
      numeroFir: `TSTB${String(progressivo).padStart(5, '0')}XY`,
      qrCodeBytes: Buffer.from(`qr-${progressivo}`).toString('base64'),
      dataVidimazione: new Date(),
      ...extra,
    })

    it('un doppio inserimento dello stesso progressivo produce una sola riga e dice quale ha inserito', async () => {
      expect(await repo.inserisciSeAssente(tenantId, nuovo(7))).toBe(true)
      expect(await repo.inserisciSeAssente(tenantId, nuovo(7))).toBe(false)
      expect(
        await prisma.rentriNumeroVidimato.count({
          where: { tenantId, codiceBlocco: CODICE_BLOCCO, progressivo: 7 },
        })
      ).toBe(1)
    })

    it('due inserimenti simultanei: una sola riga, nessun errore', async () => {
      const esiti = await Promise.all([
        repo.inserisciSeAssente(tenantId, nuovo(9)),
        repo.inserisciSeAssente(tenantId, nuovo(9)),
        repo.inserisciSeAssente(tenantId, nuovo(9)),
      ])
      expect(esiti.filter(Boolean)).toHaveLength(1)
      expect(await prisma.rentriNumeroVidimato.count({ where: { tenantId, progressivo: 9 } })).toBe(
        1
      )
    })

    it('non tocca un numero gia presente (nemmeno se USATO): niente numero riportato a DISPONIBILE', async () => {
      await popolaScorta(1)
      const usato = await repo.consumaProssimoDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        firId: randomUUID(),
      })
      expect(usato?.stato).toBe('USATO')
      expect(
        await repo.inserisciSeAssente(tenantId, nuovo(1, { numeroFir: 'ALTRO000001XY' }))
      ).toBe(false)
      const riga = await prisma.rentriNumeroVidimato.findFirstOrThrow({
        where: { tenantId, progressivo: 1 },
      })
      expect(riga).toMatchObject({ stato: 'USATO', numeroFir: usato?.numeroFir })
    })

    it('la riga inserita e DISPONIBILE con i dati dell ente; blocco e azienda diversi non confliggono', async () => {
      const altroTenant = await prisma.tenant.create({
        data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Altra Scorta SRL', country: 'IT' },
      })
      try {
        expect(await repo.inserisciSeAssente(tenantId, nuovo(3))).toBe(true)
        expect(await repo.inserisciSeAssente(altroTenant.id, nuovo(3))).toBe(true)
        expect(
          await repo.inserisciSeAssente(tenantId, nuovo(3, { codiceBlocco: 'BLK-ALTRO' }))
        ).toBe(true)
        const riga = await prisma.rentriNumeroVidimato.findFirstOrThrow({
          where: { tenantId, progressivo: 3, codiceBlocco: CODICE_BLOCCO },
        })
        expect(riga).toMatchObject({
          stato: 'DISPONIBILE',
          numeroFir: 'TSTB00003XY',
          numIscrSito: NUM_ISCR_SITO,
        })
      } finally {
        await prisma.rentriNumeroVidimato.deleteMany({ where: { tenantId: altroTenant.id } })
        await cancellaAziendeDiProva(prisma, altroTenant.id).catch(() => undefined)
        await prisma.rentriNumeroVidimato.deleteMany({
          where: { tenantId, codiceBlocco: 'BLK-ALTRO' },
        })
      }
    })

    it('progressiviNoti: solo quelli gia presenti per quell azienda e blocco, in qualunque stato', async () => {
      await popolaScorta(3)
      await repo.consumaProssimoDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        firId: randomUUID(),
      })
      await repo.inserisciSeAssente(tenantId, nuovo(2, { codiceBlocco: 'BLK-ALTRO' }))
      try {
        expect(await repo.progressiviNoti(tenantId, CODICE_BLOCCO, [1, 2, 3, 4, 5])).toEqual(
          new Set([1, 2, 3])
        )
        expect(await repo.progressiviNoti(tenantId, CODICE_BLOCCO, [])).toEqual(new Set())
        expect(await repo.progressiviNoti(randomUUID(), CODICE_BLOCCO, [1, 2])).toEqual(new Set())
      } finally {
        await prisma.rentriNumeroVidimato.deleteMany({
          where: { tenantId, codiceBlocco: 'BLK-ALTRO' },
        })
      }
    })

    it('massimoProgressivo: null senza righe, altrimenti il massimo del blocco (anche USATI), solo dell azienda', async () => {
      expect(await repo.massimoProgressivo(tenantId, CODICE_BLOCCO)).toBeNull()
      await popolaScorta(3)
      await repo.consumaProssimoDisponibile(tenantId, {
        numIscrSito: NUM_ISCR_SITO,
        firId: randomUUID(),
      })
      await repo.inserisciSeAssente(tenantId, nuovo(40, { codiceBlocco: 'BLK-ALTRO' }))
      try {
        expect(await repo.massimoProgressivo(tenantId, CODICE_BLOCCO)).toBe(3)
        expect(await repo.massimoProgressivo(tenantId, 'BLK-ALTRO')).toBe(40)
        expect(await repo.massimoProgressivo(randomUUID(), CODICE_BLOCCO)).toBeNull()
      } finally {
        await prisma.rentriNumeroVidimato.deleteMany({
          where: { tenantId, codiceBlocco: 'BLK-ALTRO' },
        })
      }
    })
  })
})
