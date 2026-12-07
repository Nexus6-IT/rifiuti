import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { AnnullaTrasmissioneFirUseCase } from './annulla-trasmissione-fir.use-case'
import { LeggiTrasmissioniFirUseCase } from './leggi-trasmissioni-fir.use-case'
import { TrasmissioniRentriInMemoria } from './trasmissioni-rentri.in-memoria'

/** Unitari di annullamento, elenco e lettura per FIR delle trasmissioni dei pericolosi (FIR in viaggio P12). */
describe('annullamento e lettura delle trasmissioni dei FIR pericolosi', () => {
  const TENANT = 'tenant-1'
  const PIVA = '01234567890'
  const SITO = 'OP1234ABC000002-AB0002'
  const NUMERO = 'BCDFG000001BC'
  const logger: any = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }

  function fir(cer = '150110*', stato: any = 'Accettato', trasportatore = false): FIR {
    const parte = (nostra: boolean) => ({
      ragioneSociale: 'Soggetto SRL',
      partitaIva: nostra ? PIVA : '09876543210',
    })
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: cer, quantita: 10 },
      produttore: parte(false),
      trasportatore: parte(trasportatore),
      destinatario: parte(!trasportatore),
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(NUMERO)
    f.applyRentriStato(stato)
    return f
  }

  async function conTrasmessa(f: FIR) {
    const repo = new TrasmissioniRentriInMemoria()
    const e = await repo.creaEstratta(TENANT, { firId: f.id, numeroFir: NUMERO, numIscrSito: SITO })
    const t = await repo.segnaTrasmessa(TENANT, e.id, 'tr-ente-1')
    return { repo, t: t! }
  }

  async function regola(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p
    } catch (e) {
      return e instanceof DomainException ? (e.metadata?.rule as string) : `altro: ${String(e)}`
    }
    return undefined
  }

  describe('AnnullaTrasmissioneFirUseCase', () => {
    function costruisci(f: FIR, repo: TrasmissioniRentriInMemoria, annulla: jest.Mock) {
      const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
      return new AnnullaTrasmissioneFirUseCase(
        { findById: jest.fn().mockResolvedValue(f) } as any,
        { annullaTrasmissione: annulla } as any,
        repo,
        moduli as any,
        logger
      )
    }

    it("annulla presso l'ente con l'identificativo dell'ente e segna ANNULLATA", async () => {
      const f = fir()
      const { repo, t } = await conTrasmessa(f)
      const annulla = jest.fn().mockResolvedValue(undefined)
      const esito = await costruisci(f, repo, annulla).execute({
        trasmissioneId: t.id,
        tenantId: TENANT,
        ruolo: 'ADMIN',
      })
      expect(annulla).toHaveBeenCalledWith(SITO, 'tr-ente-1', TENANT)
      expect(esito.trasmissione.stato).toBe('ANNULLATA')
      expect(esito.giaAnnullataPressoEnte).toBe(false)
    })

    it('solo un amministratore annulla: OPERATOR e VIEWER non chiamano l ente', async () => {
      const f = fir()
      const { repo, t } = await conTrasmessa(f)
      const annulla = jest.fn().mockResolvedValue(undefined)
      for (const ruolo of ['OPERATOR', 'VIEWER', 'CONSULTANT']) {
        expect(
          await regola(
            costruisci(f, repo, annulla).execute({ trasmissioneId: t.id, tenantId: TENANT, ruolo })
          )
        ).toBe('TRASMISSIONE_ANNULLAMENTO_SOLO_ADMIN')
      }
      expect(annulla).not.toHaveBeenCalled()
      expect((await repo.leggi(TENANT, t.id))?.stato).toBe('TRASMESSA')
    })

    it('400 dell’ente (gia annullata): il registro si allinea senza errore', async () => {
      const f = fir()
      const { repo, t } = await conTrasmessa(f)
      const annulla = jest
        .fn()
        .mockRejectedValue(new RentriApiError(400, 'Gia annullata', undefined, false))
      const esito = await costruisci(f, repo, annulla).execute({
        trasmissioneId: t.id,
        tenantId: TENANT,
        ruolo: 'ADMIN',
      })
      expect(esito).toMatchObject({ giaAnnullataPressoEnte: true })
      expect(esito.trasmissione.stato).toBe('ANNULLATA')
    })

    it('404 e 403 dell’ente: regole dedicate, la riga resta TRASMESSA', async () => {
      const f = fir()
      const { repo, t } = await conTrasmessa(f)
      const cmd = { trasmissioneId: t.id, tenantId: TENANT, ruolo: 'ADMIN' }
      expect(
        await regola(
          costruisci(
            f,
            repo,
            jest.fn().mockRejectedValue(new RentriApiError(404, 'x', undefined, false))
          ).execute(cmd)
        )
      ).toBe('TRASMISSIONE_NON_TROVATA_PRESSO_ENTE')
      expect(
        await regola(
          costruisci(
            f,
            repo,
            jest.fn().mockRejectedValue(new RentriApiError(403, 'x', undefined, false))
          ).execute(cmd)
        )
      ).toBe('TRASMISSIONE_NON_CONSENTITA')
      expect((await repo.leggi(TENANT, t.id))?.stato).toBe('TRASMESSA')
    })

    it('una trasmissione non inviata o gia annullata non si annulla; altro tenant: 404', async () => {
      const f = fir()
      const repo = new TrasmissioniRentriInMemoria()
      const e = await repo.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      const annulla = jest.fn()
      const uc = costruisci(f, repo, annulla)
      expect(
        await regola(uc.execute({ trasmissioneId: e.id, tenantId: TENANT, ruolo: 'ADMIN' }))
      ).toBe('TRASMISSIONE_NON_ANNULLABILE')
      await expect(
        uc.execute({ trasmissioneId: e.id, tenantId: 'altro', ruolo: 'ADMIN' })
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
      expect(annulla).not.toHaveBeenCalled()
    })
  })

  describe('LeggiTrasmissioniFirUseCase', () => {
    function costruisci(f: FIR | null, repo: TrasmissioniRentriInMemoria, successivo = false) {
      const prisma = {
        tenant: {
          findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: PIVA }),
        },
      }
      const destinatarioCorrente = {
        aziendaEDestinatarioLocale: jest.fn().mockResolvedValue(successivo),
        aziendaEDestinatario: jest.fn(),
      }
      return new LeggiTrasmissioniFirUseCase(
        { findById: jest.fn().mockResolvedValue(f) } as any,
        repo,
        prisma as any,
        destinatarioCorrente as any
      )
    }

    it('FIR pericoloso accettato, destinatario nostro: si puo trasmettere, non per conto', async () => {
      const f = fir()
      const { repo, t } = await conTrasmessa(f)
      const r = await costruisci(f, repo).perFir(f.id, TENANT)
      expect(r).toMatchObject({
        pericoloso: true,
        puoTrasmettere: true,
        puoTrasmetterePerConto: false,
      })
      expect(r.inVigore?.id).toBe(t.id)
    })

    it('primo trasportatore: puo trasmettere anche per conto del produttore', async () => {
      const f = fir('150110*', 'Accettato', true)
      const r = await costruisci(f, new TrasmissioniRentriInMemoria()).perFir(f.id, TENANT)
      expect(r).toMatchObject({
        puoTrasmettere: true,
        puoTrasmetterePerConto: true,
        inVigore: null,
      })
    })

    it('non pericoloso o non ancora accettato: niente da trasmettere', async () => {
      const npe = fir('150106')
      expect(
        await costruisci(npe, new TrasmissioniRentriInMemoria()).perFir(npe.id, TENANT)
      ).toMatchObject({
        pericoloso: false,
        puoTrasmettere: false,
      })
      const inCorso = fir('150110*', 'InserimentoAccettazione')
      expect(
        await costruisci(inCorso, new TrasmissioniRentriInMemoria()).perFir(inCorso.id, TENANT)
      ).toMatchObject({ pericoloso: true, puoTrasmettere: false })
    })

    it('destinatario successivo locale (P8): puo trasmettere; solo dati locali, mai l’ente', async () => {
      const f = fir('150110*', 'Accettato', true)
      // L'azienda e il trasportatore del FIR: per provare il successivo si usa un FIR in cui non compare.
      const estraneo = FIR.create({
        produttoreId: 'p',
        trasportatoreId: 't',
        destinatarioId: 'd',
        tenantId: TENANT,
        rifiuto: { cerCode: '150110*', quantita: 10 },
        produttore: { ragioneSociale: 'A', partitaIva: '09876543210' },
        trasportatore: { ragioneSociale: 'B', partitaIva: '09876543211' },
        destinatario: { ragioneSociale: 'C', partitaIva: '09876543212' },
      } as any)
      estraneo.emetti('FIR-TEST-000002', {
        firmatario: 'x',
        timestamp: new Date(),
        certificato: 'c',
      })
      estraneo.markRENTRISynced(NUMERO)
      estraneo.applyRentriStato('Accettato')
      const repo = new TrasmissioniRentriInMemoria()
      expect(
        (await costruisci(estraneo, repo, false).perFir(estraneo.id, TENANT)).puoTrasmettere
      ).toBe(false)
      expect(
        (await costruisci(estraneo, repo, true).perFir(estraneo.id, TENANT)).puoTrasmettere
      ).toBe(true)
      expect(f.id).toBeDefined()
    })

    it('una riga ESTRATTA oltre le 24 ore e interrotta; una recente o una TRASMESSA no', async () => {
      const f = fir()
      const { repo } = await conTrasmessa(f) // TRASMESSA recente
      const orfana = await repo.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: 'OP1234ABC000003-AB0003',
      })
      const recente = await repo.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: 'OP1234ABC000004-AB0004',
      })
      repo.righe.find(r => r.id === orfana.id)!.creataIl = new Date(Date.now() - 25 * 3600_000)
      repo.righe.find(r => r.id === recente.id)!.creataIl = new Date(Date.now() - 23 * 3600_000)
      const uc = costruisci(f, repo)
      const delFir = await uc.perFir(f.id, TENANT)
      const per = (id: string) => delFir.trasmissioni.find(t => t.id === id)!.interrotta
      expect(per(orfana.id)).toBe(true)
      expect(per(recente.id)).toBe(false)
      expect(delFir.trasmissioni.filter(t => t.stato === 'TRASMESSA')[0].interrotta).toBe(false)
      const elenco = await uc.elenca(TENANT, {})
      expect(elenco.righe.filter(r => r.interrotta).map(r => r.id)).toEqual([orfana.id])
    })

    it('FIR di un altro tenant: NOT_FOUND', async () => {
      const f = fir()
      await expect(
        costruisci(f, new TrasmissioniRentriInMemoria()).perFir(f.id, 'altro')
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })

    it('elenco con filtri per stato e FIR, paginato', async () => {
      const f = fir()
      const { repo } = await conTrasmessa(f)
      await repo.creaEstratta(TENANT, { firId: f.id, numeroFir: NUMERO, numIscrSito: SITO })
      const uc = costruisci(f, repo)
      expect((await uc.elenca(TENANT, { stato: 'TRASMESSA' })).totale).toBe(1)
      expect((await uc.elenca(TENANT, { firId: f.id, perPagina: 1 })).righe).toHaveLength(1)
      expect((await uc.elenca('altro', {})).totale).toBe(0)
    })
    it("la lettura e l'elenco non chiamano mai l'ente: solo dati locali", async () => {
      const f = fir()
      const { repo } = await conTrasmessa(f)
      const destinatarioCorrente = {
        aziendaEDestinatarioLocale: jest.fn().mockResolvedValue(false),
        // Variante che puo' interrogare l'ente: in lettura non deve essere usata.
        aziendaEDestinatario: jest.fn(),
      }
      const prisma = {
        tenant: {
          findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: PIVA }),
        },
      }
      const uc = new LeggiTrasmissioniFirUseCase(
        { findById: jest.fn().mockResolvedValue(f) } as any,
        repo,
        prisma as any,
        destinatarioCorrente as any
      )
      await uc.perFir(f.id, TENANT)
      await uc.elenca(TENANT, {})
      expect(destinatarioCorrente.aziendaEDestinatario).not.toHaveBeenCalled()
    })
  })
})
