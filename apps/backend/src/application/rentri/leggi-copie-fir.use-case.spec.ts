import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CopieRentriInMemoria } from './copie-rentri.in-memoria'
import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { LeggiCopieFirUseCase } from './leggi-copie-fir.use-case'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'

/**
 * Seguito P10 (1.1): il destinatario SUCCESSIVO puo' essere un altro tenant, senza righe locali di destinatari
 * successivi. La lettura non chiama mai l'ente: l'azienda che non e' un altro soggetto noto del FIR vede
 * «Restituisci la copia» e all'azione decide l'ente.
 */
describe('LeggiCopieFirUseCase: successivo su un altro tenant', () => {
  const T_ORIGINE = 'tenant-origine'
  const T_B = 'tenant-b'
  const CF_ORIGINE = '01234567890'
  const CF_B = '09876543210'
  const CF_PRODUTTORE = '11111111111'
  const CF_TRASPORTATORE = '22222222222'
  const NUMERO = 'BCDFG000001BC'

  function fir(tenantId: string): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
      produttore: { ragioneSociale: 'Prod', partitaIva: CF_PRODUTTORE },
      trasportatore: { ragioneSociale: 'Trasp', partitaIva: CF_TRASPORTATORE },
      destinatario: { ragioneSociale: 'Dest', partitaIva: CF_ORIGINE },
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(NUMERO)
    f.applyRentriStato('Accettato')
    return f
  }

  /** Due tenant con archivi separati: ciascuno ha il proprio FIR, le proprie copie e i propri successivi. */
  function costruisci() {
    const firOrigine = fir(T_ORIGINE)
    const firB = fir(T_B)
    const firs = [firOrigine, firB]
    const firRepo = { findById: jest.fn(async (id: string) => firs.find(f => f.id === id) ?? null) }
    const identificativi: Record<string, { codiceFiscale: string | null; partitaIva: string }> = {
      [T_ORIGINE]: { codiceFiscale: null, partitaIva: CF_ORIGINE },
      [T_B]: { codiceFiscale: null, partitaIva: CF_B },
    }
    const prisma = {
      tenant: {
        findUnique: jest.fn(async ({ where }: any) => identificativi[where.id] ?? null),
      },
    }
    const leggiFormulario = jest.fn().mockRejectedValue(new Error('l ente non va chiamato'))
    const copie = new CopieRentriInMemoria()
    const successivi = new DestinatariSuccessiviInMemoria()
    const leggi = new LeggiCopieFirUseCase(
      firRepo as any,
      copie,
      new RisolviDestinatarioCorrente(
        prisma as any,
        { leggiFormulario },
        { listForTenant: jest.fn().mockResolvedValue([]) },
        successivi,
        { warn: jest.fn() }
      )
    )
    return { leggi, firOrigine, firB, leggiFormulario, successivi }
  }

  it('il tenant B, successivo senza righe locali, puo restituire senza chiamare l ente', async () => {
    const { leggi, firB, leggiFormulario } = costruisci()
    const r = await leggi.execute(firB.id, T_B)
    expect(r.puoRestituire).toBe(true)
    expect(leggiFormulario).not.toHaveBeenCalled()
  })

  it('il destinatario di partenza con un successivo locale resta a false', async () => {
    const { leggi, firOrigine, successivi, leggiFormulario } = costruisci()
    await successivi.aggiungi(T_ORIGINE, firOrigine.id, {
      destinatarioId: null,
      sedeId: null,
      denominazione: 'Nuovo',
      codiceFiscale: CF_B,
      numIscrSito: null,
      indirizzo: null,
      corpo: {},
      eventoInvioId: 'ev1',
    })
    expect((await leggi.execute(firOrigine.id, T_ORIGINE)).puoRestituire).toBe(false)
    expect(leggiFormulario).not.toHaveBeenCalled()
  })

  it('il produttore del FIR non puo restituire', async () => {
    const { leggi, firB } = costruisci()
    const prisma = (leggi as any).destinatarioCorrente.prisma
    prisma.tenant.findUnique.mockResolvedValue({ codiceFiscale: null, partitaIva: CF_PRODUTTORE })
    expect((await leggi.execute(firB.id, T_B)).puoRestituire).toBe(false)
  })

  it('il trasportatore del FIR non puo restituire', async () => {
    const { leggi, firB } = costruisci()
    const prisma = (leggi as any).destinatarioCorrente.prisma
    prisma.tenant.findUnique.mockResolvedValue({
      codiceFiscale: CF_TRASPORTATORE,
      partitaIva: CF_TRASPORTATORE,
    })
    expect((await leggi.execute(firB.id, T_B)).puoRestituire).toBe(false)
  })

  it('senza identificativi dell azienda non si deduce nulla: false', async () => {
    const { leggi, firB } = costruisci()
    const prisma = (leggi as any).destinatarioCorrente.prisma
    prisma.tenant.findUnique.mockResolvedValue({ codiceFiscale: null, partitaIva: '' })
    expect((await leggi.execute(firB.id, T_B)).puoRestituire).toBe(false)
  })
})
