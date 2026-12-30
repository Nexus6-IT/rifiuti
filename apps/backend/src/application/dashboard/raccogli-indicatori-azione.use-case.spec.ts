import { SedePrincipaleNonAttivaError } from '../rentri/scorta/sede-principale-non-attiva'
import { RaccogliIndicatoriAzioneUseCase } from './raccogli-indicatori-azione.use-case'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { FEATURE_KEYS } from '../admin/feature-catalog'

const TUTTI_I_MODULI = new Set(FEATURE_KEYS)

const TENANT = 'tenant-uuid-001'

// L'use case legge tutti i model dal client esteso `this.prisma.db.<model>`
// (difesa in profondità RLS, rilievo revisione finale 2026-09-11), non dal
// client nudo: il mock riproduce quella forma, non `prisma.<model>` diretto.
function buildPrisma(overrides: any = {}): PrismaService {
  return {
    db: {
      rentriUnitaLocale: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      firXfirRentri: { groupBy: jest.fn().mockResolvedValue([]) },
      ...overrides,
      fIR: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
        ...(overrides.fIR ?? {}),
      },
    },
  } as unknown as PrismaService
}

const SEDE = 'OP0001AAA000001-MI0001'
/** Sorgente del consumo: di default AUTOMATICA con `SEDE` come principale. */
function buildSorgente(consumo: { numIscrSito: string } | null = { numIscrSito: SEDE }) {
  return { perTenant: jest.fn().mockResolvedValue(consumo) } as any
}

function buildScortaRepo(overrides: any = {}) {
  return {
    contaTotaleDisponibili: jest.fn().mockResolvedValue(0),
    ...overrides,
  }
}

describe('RaccogliIndicatoriAzioneUseCase', () => {
  describe('FIR pericolosi da trasmettere (P12, D7)', () => {
    const ADESSO = new Date()
    const giorniFa = (n: number) => new Date(ADESSO.getTime() - n * 24 * 60 * 60 * 1000)
    const riga = (id: string, aggiornato: Date, cer = '150110*', hp: string | null = null) => ({
      id,
      rentriNumeroFir: `FIR${id}`,
      cerCode: cer,
      wasteHazardClasses: hp,
      updatedAt: aggiornato,
    })

    it('nessun FIR pericoloso da trasmettere: nessuna voce', async () => {
      const prisma = buildPrisma()
      const r = await new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      expect(r.voci.find(v => v.chiave === 'trasmissione-pericolosi')).toBeUndefined()
    })

    it('la query cerca solo FIR del tenant, accettati, non bloccati e senza trasmissione in vigore: non trasmette nulla', async () => {
      const prisma = buildPrisma()
      await new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      const { where } = (prisma.db.fIR.findMany as jest.Mock).mock.calls[0][0]
      expect(where).toMatchObject({
        tenantId: TENANT,
        rentriStatoFormulario: { in: ['Accettato', 'RespintoAccettatoParzialmente'] },
        bloccatoInvio: false,
        trasmissioniPericolosi: { none: { stato: 'TRASMESSA' } },
      })
    })

    it('FIR recente: voce informativa; oltre il termine indicativo: avviso con il conteggio', async () => {
      const recente = buildPrisma({
        fIR: { findMany: jest.fn().mockResolvedValue([riga('1', giorniFa(1))]) },
      })
      const a = await new RaccogliIndicatoriAzioneUseCase(
        recente,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      const voceA = a.voci.find(v => v.chiave === 'trasmissione-pericolosi')
      expect(voceA).toMatchObject({
        gravita: 'informativo',
        azione: { rotta: '/rentri/trasmissioni' },
      })
      expect(voceA?.dettaglio).toContain('1 FIR')

      const vecchio = buildPrisma({
        fIR: {
          findMany: jest.fn().mockResolvedValue([riga('1', giorniFa(30)), riga('2', giorniFa(1))]),
        },
      })
      const b = await new RaccogliIndicatoriAzioneUseCase(
        vecchio,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      const voceB = b.voci.find(v => v.chiave === 'trasmissione-pericolosi')
      expect(voceB?.gravita).toBe('avviso')
      expect(voceB?.dettaglio).toContain('2 FIR')
      expect(voceB?.dettaglio).toContain('1 oltre il termine indicativo')
      // Nessun testo di sanzione o scadenza di legge: il termine non e' confermato.
      expect(voceB?.dettaglio).not.toMatch(/sanzion|per legge/i)
    })

    it("la data di accettazione e' quella del primo xFIR finale archiviato, non l'ultimo aggiornamento", async () => {
      const prisma = buildPrisma({
        fIR: { findMany: jest.fn().mockResolvedValue([riga('1', giorniFa(1))]) },
        firXfirRentri: {
          groupBy: jest
            .fn()
            .mockResolvedValue([{ firId: '1', _min: { scaricatoIl: giorniFa(20) } }]),
        },
      })
      const r = await new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      const voce = r.voci.find(v => v.chiave === 'trasmissione-pericolosi')
      expect(voce?.gravita).toBe('avviso')
      expect(voce?.dettaglio).toContain('da 20 giorni')
    })

    it('un codice senza asterisco con HP vuote non e pericoloso: escluso anche se la colonna e valorizzata', async () => {
      const prisma = buildPrisma({
        fIR: { findMany: jest.fn().mockResolvedValue([riga('1', giorniFa(30), '150106', ' ')]) },
      })
      const r = await new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      ).raccogli(TENANT, TUTTI_I_MODULI)
      expect(r.voci.find(v => v.chiave === 'trasmissione-pericolosi')).toBeUndefined()
    })
  })

  describe('formulari da trasmettere a RENTRI', () => {
    it('con formulari emessi e non sincronizzati restituisce una voce di gravità avviso', async () => {
      const prisma = buildPrisma({
        fIR: {
          groupBy: jest
            .fn()
            .mockResolvedValue([{ rentriSyncStatus: 'PENDING', _count: { _all: 3 } }]),
        },
      })
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      )

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(1)
      const [voce] = risultato.voci
      expect(voce.chiave).toBe('formulari-da-trasmettere')
      expect(voce.gravita).toBe('avviso')
      expect(voce.dettaglio).toMatch(/3/)
      expect(voce.azione?.rotta).toBe('/fir')

      expect(prisma.db.fIR.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: TENANT }),
        })
      )
    })

    it('con almeno un tentativo fallito restituisce gravità critico', async () => {
      const prisma = buildPrisma({
        fIR: {
          groupBy: jest.fn().mockResolvedValue([
            { rentriSyncStatus: 'PENDING', _count: { _all: 2 } },
            { rentriSyncStatus: 'FAILED', _count: { _all: 1 } },
          ]),
        },
      })
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      )

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(1)
      expect(risultato.voci[0].gravita).toBe('critico')
      expect(risultato.voci[0].dettaglio).toMatch(/3/)
      expect(risultato.voci[0].dettaglio).toMatch(/1/)
    })

    it('senza formulari da trasmettere non genera alcuna voce', async () => {
      const prisma = buildPrisma()
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      )

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(0)
    })

    it('esclude i formulari ANNULLATI dal conteggio (un documento chiuso non va trasmesso)', async () => {
      const prisma = buildPrisma()
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      )

      await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      const { where } = (prisma.db.fIR.groupBy as jest.Mock).mock.calls[0][0]
      expect(where.status.notIn).toContain('CANCELLED')
    })
  })

  describe('numeri vidimati pronti', () => {
    it('con una sede sotto la soglia configurata restituisce una voce di gravità avviso', async () => {
      const prisma = buildPrisma({
        rentriUnitaLocale: {
          findMany: jest.fn().mockResolvedValue([
            {
              numIscrSito: 'OP0001AAA000001-MI0001',
              denominazione: 'Sede di Milano',
              dimensioneScortaDesiderata: 10,
            },
          ]),
        },
      })
      const scortaRepo = buildScortaRepo({ contaTotaleDisponibili: jest.fn().mockResolvedValue(2) })
      const useCase = new RaccogliIndicatoriAzioneUseCase(prisma, scortaRepo, buildSorgente())

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(1)
      const [voce] = risultato.voci
      expect(voce.gravita).toBe('avviso')
      expect(voce.titolo).toMatch(/Sede di Milano/)
      expect(voce.dettaglio).toMatch(/2/)
      expect(voce.dettaglio).toMatch(/10/)
      expect(voce.azione?.rotta).toBe('/rentri/blocchi')

      expect(scortaRepo.contaTotaleDisponibili).toHaveBeenCalledWith(
        TENANT,
        'OP0001AAA000001-MI0001'
      )
    })

    it('con la principale non attiva le voci restano, senza far fallire il cruscotto', async () => {
      const prisma = buildPrisma({
        rentriUnitaLocale: {
          findMany: jest.fn().mockResolvedValue([
            {
              numIscrSito: SEDE,
              denominazione: 'Sede di Milano',
              dimensioneScortaDesiderata: 10,
            },
          ]),
        },
      })
      const sorgente = {
        perTenant: jest.fn().mockRejectedValue(new SedePrincipaleNonAttivaError(null)),
      } as any
      const useCase = new RaccogliIndicatoriAzioneUseCase(prisma, buildScortaRepo(), sorgente)

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(1)
    })

    it('con la scorta ESAURITA (0 disponibili) la gravità è critico: a quel punto non si emette più', async () => {
      const prisma = buildPrisma({
        rentriUnitaLocale: {
          findMany: jest.fn().mockResolvedValue([
            {
              numIscrSito: 'OP0001AAA000001-MI0001',
              denominazione: 'Sede di Milano',
              dimensioneScortaDesiderata: 10,
            },
          ]),
        },
      })
      const scortaRepo = buildScortaRepo({ contaTotaleDisponibili: jest.fn().mockResolvedValue(0) })
      const useCase = new RaccogliIndicatoriAzioneUseCase(prisma, scortaRepo, buildSorgente())

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      const [voce] = risultato.voci
      expect(voce.gravita).toBe('critico')
      expect(voce.titolo).toMatch(/esaurit/i)
      expect(voce.titolo).toMatch(/Sede di Milano/)
      expect(voce.azione?.rotta).toBe('/rentri/blocchi')
    })

    it.each([
      ['emissione che non consuma scorta (MANUALE, senza certificato...)', null],
      ['sede diversa da quella da cui si consuma (non principale)', { numIscrSito: 'ALTRA-SEDE' }],
    ])('scorta a zero con %s: avviso, mai critico', async (_nome, consumo) => {
      const prisma = buildPrisma({
        rentriUnitaLocale: {
          findMany: jest.fn().mockResolvedValue([
            {
              numIscrSito: SEDE,
              denominazione: 'Sede di Milano',
              dimensioneScortaDesiderata: 10,
            },
          ]),
        },
      })
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo({ contaTotaleDisponibili: jest.fn().mockResolvedValue(0) }),
        buildSorgente(consumo)
      )

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci[0].gravita).toBe('avviso')
    })

    it('con una sede sopra la soglia configurata restituisce una voce di gravità informativo', async () => {
      const prisma = buildPrisma({
        rentriUnitaLocale: {
          findMany: jest.fn().mockResolvedValue([
            {
              numIscrSito: 'OP0001AAA000001-MI0001',
              denominazione: 'Sede di Milano',
              dimensioneScortaDesiderata: 10,
            },
          ]),
        },
      })
      const scortaRepo = buildScortaRepo({
        contaTotaleDisponibili: jest.fn().mockResolvedValue(25),
      })
      const useCase = new RaccogliIndicatoriAzioneUseCase(prisma, scortaRepo, buildSorgente())

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(1)
      expect(risultato.voci[0].gravita).toBe('informativo')
    })

    it('senza sedi con soglia configurata non genera alcuna voce', async () => {
      const prisma = buildPrisma()
      const useCase = new RaccogliIndicatoriAzioneUseCase(
        prisma,
        buildScortaRepo(),
        buildSorgente()
      )

      const risultato = await useCase.raccogli(TENANT, TUTTI_I_MODULI)

      expect(risultato.voci).toHaveLength(0)
      expect(prisma.db.rentriUnitaLocale.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: TENANT }),
        })
      )
    })
  })
})
