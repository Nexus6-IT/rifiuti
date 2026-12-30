import { createHash } from 'crypto'
import { TenantContext } from '../../../../core/context/tenant-context'
import { DomainException } from '../../../../domain/shared/domain-exception'
import { CaricaCopiaDifferitaUseCase } from './carica-copia-differita.use-case'
import type { CopiaDifferitaConFile } from './copia-differita'
import { traduciErroreScansione } from './esito-caricamento-scansione'

const PDF = Buffer.from('%PDF-1.4\n%sintetico\n', 'latin1')

const riga = (o: Partial<CopiaDifferitaConFile> = {}): CopiaDifferitaConFile => ({
  id: 'c1',
  tenantId: 't1',
  firId: 'f1',
  periodoId: 'p1',
  numeroFir: 'XYZW123456BC',
  nomeFile: 'scan.pdf',
  mime: 'application/pdf',
  dimensioneByte: PDF.length,
  stato: 'DA_CARICARE',
  copiaId: null,
  erroreCodice: null,
  salvataIl: new Date(),
  caricataIl: null,
  file: PDF,
  dati: {
    numeroFir: 'XYZW123456BC',
    dataEmissione: '2026-12-10T00:00:00.000Z',
    produttore: { codiceFiscale: '12345678903', denominazione: 'Produttore Srl' },
    trasportatori: [{ codiceFiscale: '12345678903', denominazione: 'Trasporti Srl' }],
    note: 'nota',
  },
  ...o,
})

function crea(
  o: {
    riga?: CopiaDifferitaConFile | null
    annullato?: boolean
    carica?: jest.Mock
    caricata?: 'CARICATA' | 'DA_CONFERMARE' | 'NON_APERTA'
    reclamo?: boolean
    altri?: { registrata: boolean; incerta: { dal: Date; nomeFile: string | null } | null }
  } = {}
) {
  const repo = {
    reclama: jest.fn().mockResolvedValue(o.reclamo ?? true),
    leggiConFile: jest.fn().mockResolvedValue('riga' in o ? o.riga : riga()),
    altriInvii: jest.fn().mockResolvedValue(o.altri ?? { registrata: false, incerta: null }),
    firAnnullato: jest.fn().mockResolvedValue(o.annullato ?? false),
    segnaCaricata: jest.fn().mockResolvedValue(o.caricata ?? 'CARICATA'),
    segnaErrore: jest.fn().mockResolvedValue(true),
    annulla: jest.fn().mockResolvedValue(true),
    rilascia: jest.fn().mockResolvedValue(true),
  }
  const carica =
    o.carica ?? jest.fn().mockResolvedValue({ copia: { id: 'copia-1' }, giaPresente: false })
  const moduleRef = { get: jest.fn().mockReturnValue({ execute: carica }) }
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const uc = new CaricaCopiaDifferitaUseCase(repo as never, moduleRef as never, logger as never)
  return { uc, repo, carica, logger }
}

async function errore(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  return undefined
}

describe('CaricaCopiaDifferitaUseCase', () => {
  it('carica con i dati salvati, segna CARICATA con la copia e non scrive altro', async () => {
    const { uc, repo, carica } = crea()
    const r = await uc.execute('t1', 'c1')
    expect(r).toEqual({ copiaId: 'copia-1', giaPresente: false })
    const cmd = carica.mock.calls[0][0]
    expect(cmd.tenantId).toBe('t1')
    expect(cmd.file).toEqual({
      nomeFile: 'scan.pdf',
      contenuto: PDF,
      mimeDichiarato: 'application/pdf',
    })
    expect(cmd.numeroFir).toBe('XYZW123456BC')
    // Il FIR di continuita' non ha rentriNumeroFir: il legame deve viaggiare per id, non per numero.
    expect(cmd.firId).toBe('f1')
    expect(cmd.dataEmissione).toEqual(new Date('2026-12-10T00:00:00.000Z'))
    expect(cmd.produttore.denominazione).toBe('Produttore Srl')
    expect(cmd.note).toBe('nota')
    expect(repo.segnaCaricata).toHaveBeenCalledWith('t1', 'c1', 'copia-1')
    expect(repo.segnaErrore).not.toHaveBeenCalled()
  })

  it('dal job, senza contesto: il caricamento gira nel contesto dell azienda della scansione (RLS)', async () => {
    let visto: string | null = null
    const { uc } = crea({
      carica: jest.fn().mockImplementation(async () => {
        await Promise.resolve()
        visto = TenantContext.getStoreTenantId()
        return { copia: { id: 'copia-1' }, giaPresente: false }
      }),
    })
    expect(TenantContext.getStoreTenantId()).toBeNull()
    await uc.execute('t1', 'c1')
    expect(visto).toBe('t1')
  })

  it('«gia presente» (stessa scansione gia registrata) chiude comunque la scansione salvata', async () => {
    const { uc, repo } = crea({
      carica: jest.fn().mockResolvedValue({ copia: { id: 'copia-0' }, giaPresente: true }),
    })
    expect(await uc.execute('t1', 'c1')).toEqual({ copiaId: 'copia-0', giaPresente: true })
    expect(repo.segnaCaricata).toHaveBeenCalledWith('t1', 'c1', 'copia-0')
  })

  it('copia non confermata dal nostro invio: 409, scansione conservata col codice', async () => {
    const { uc, repo } = crea({ caricata: 'DA_CONFERMARE' })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.metadata?.rule).toBe('COPIA_DIFFERITA_DA_CONFERMARE')
    expect(repo.segnaErrore).toHaveBeenCalledWith('t1', 'c1', 'COPIA_DIFFERITA_DA_CONFERMARE')
  })

  it('un errore dell ente: IN_ERRORE col solo codice, errore originale rilanciato', async () => {
    const e = DomainException.businessRuleViolation(
      'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
      'rifiutata'
    )
    const { uc, repo } = crea({ carica: jest.fn().mockRejectedValue(e) })
    expect(await errore(uc.execute('t1', 'c1'))).toBe(e)
    expect(repo.segnaErrore).toHaveBeenCalledWith('t1', 'c1', 'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
    expect(repo.segnaCaricata).not.toHaveBeenCalled()
  })

  it('un errore qualunque: codice generico, mai il messaggio (puo contenere la richiesta)', async () => {
    const { uc, repo, logger } = crea({
      carica: jest.fn().mockRejectedValue(new Error('POST file_content=JVBERi0x...')),
    })
    await errore(uc.execute('t1', 'c1'))
    expect(repo.segnaErrore).toHaveBeenCalledWith('t1', 'c1', 'ERRORE_IMPREVISTO')
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('JVBERi0x')
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('JVBERi0x')
  })

  it('il FIR ha gia una copia diversa presso l ente: 409, nessun secondo invio, scansione conservata', async () => {
    const { uc, repo, carica } = crea({ altri: { registrata: true, incerta: null } })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.metadata?.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
    expect(repo.altriInvii).toHaveBeenCalledWith(
      't1',
      'f1',
      'XYZW123456BC',
      createHash('sha256').update(PDF).digest('hex')
    )
    expect(carica).not.toHaveBeenCalled()
    expect(repo.reclama).not.toHaveBeenCalled()
    expect(repo.annulla).not.toHaveBeenCalled()
    expect(repo.segnaErrore).not.toHaveBeenCalled()
  })

  it('un altro file partito da poco con esito incerto: si aspetta, codice riprovabile; dopo il margine si procede', async () => {
    const minutiFa = (m: number) => new Date(Date.now() - m * 60_000)
    const recente = crea({
      altri: { registrata: false, incerta: { dal: minutiFa(2), nomeFile: 'altro.pdf' } },
    })
    const e = await errore(recente.uc.execute('t1', 'c1'))
    expect((e as DomainException).metadata?.rule).toBe('COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA')
    expect(traduciErroreScansione(e)).toMatchObject({ definitivo: false })
    expect(recente.carica).not.toHaveBeenCalled()
    expect(recente.repo.reclama).not.toHaveBeenCalled()
    const vecchia = crea({
      altri: { registrata: false, incerta: { dal: minutiFa(11), nomeFile: 'altro.pdf' } },
    })
    await vecchia.uc.execute('t1', 'c1')
    expect(vecchia.carica).toHaveBeenCalledTimes(1)
  })

  it('possibile doppione: per il job e definitivo e chiede una persona, senza conferma nel comando', async () => {
    const e = DomainException.businessRuleViolation('COPIA_CARTACEA_POSSIBILE_DOPPIONE', 'testo')
    const { uc, repo, carica } = crea({ carica: jest.fn().mockRejectedValue(e) })
    expect(await errore(uc.execute('t1', 'c1'))).toBe(e)
    expect(carica.mock.calls[0][0].conferma).toBeUndefined()
    expect(repo.segnaErrore).toHaveBeenCalledWith('t1', 'c1', 'COPIA_CARTACEA_POSSIBILE_DOPPIONE')
    const esito = traduciErroreScansione(e)
    expect(esito).toMatchObject({ ok: false, definitivo: true })
    expect((esito as { messaggio: string }).messaggio).toMatch(
      /non è stata inviata di nuovo.*conferma/
    )
  })

  it('copia riconosciuta dall utente: nessun errore, la scansione torna in attesa col suo file', async () => {
    const { uc, repo } = crea({
      caricata: 'DA_CONFERMARE',
      carica: jest.fn().mockResolvedValue({ copia: { id: 'copia-0' }, giaPresente: true }),
    })
    const conferma = { userId: 'u1', copiaRiconosciuta: 'x' }
    expect(await uc.execute('t1', 'c1', conferma)).toEqual({
      copiaId: 'copia-0',
      giaPresente: true,
    })
    expect(repo.rilascia).toHaveBeenCalledWith('t1', 'c1')
    expect(repo.segnaErrore).not.toHaveBeenCalled()
  })

  it('copia gia registrata: si invia solo se l utente ha confermato proprio quello', async () => {
    const altri = { registrata: true, incerta: null }
    const no = crea({ altri })
    const e = await errore(
      no.uc.execute('t1', 'c1', {
        userId: 'u1',
        doppioneConfermato: { nonVerificate: [], principale: 'S' },
      })
    )
    expect((e as DomainException).metadata?.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
    expect(no.carica).not.toHaveBeenCalled()
    const si = crea({ altri })
    await si.uc.execute('t1', 'c1', { userId: 'u1', ancheSeRegistrata: true })
    expect(si.carica).toHaveBeenCalledTimes(1)
  })

  it('copia da riconoscere: per il job e definitivo e il messaggio dice cosa fare', () => {
    const esito = traduciErroreScansione(
      DomainException.businessRuleViolation('COPIA_CARTACEA_DA_VERIFICARE', 'testo')
    )
    expect(esito).toMatchObject({ ok: false, definitivo: true })
    expect((esito as { messaggio: string }).messaggio).toMatch(/Serve una persona.*se è la tua/)
  })

  it('la conferma dell utente arriva al caricamento', async () => {
    const { uc, carica } = crea()
    const conferma = { userId: 'u1', doppioneConfermato: { nonVerificate: [], principale: 'S' } }
    await uc.execute('t1', 'c1', conferma)
    expect(carica.mock.calls[0][0].conferma).toEqual(conferma)
  })

  it('FIR annullato nel frattempo: 409, nessuna chiamata, la scansione non si tocca', async () => {
    const { uc, repo, carica } = crea({ annullato: true })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.metadata?.rule).toBe('COPIA_DIFFERITA_FIR_ANNULLATO')
    expect(repo.annulla).not.toHaveBeenCalled()
    expect(repo.segnaErrore).not.toHaveBeenCalled()
    expect(carica).not.toHaveBeenCalled()
  })

  it('claim negato (un altro caricamento e in corso): 409 IN_CORSO, nessuna chiamata all ente', async () => {
    const { uc, repo, carica } = crea({ reclamo: false })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.metadata?.rule).toBe('COPIA_DIFFERITA_IN_CORSO')
    expect(carica).not.toHaveBeenCalled()
    expect(repo.segnaErrore).not.toHaveBeenCalled()
  })

  it('il claim precede la chiamata all ente', async () => {
    const { uc, repo, carica } = crea()
    await uc.execute('t1', 'c1')
    expect(repo.reclama.mock.invocationCallOrder[0]).toBeLessThan(
      carica.mock.invocationCallOrder[0]
    )
  })

  it.each(['CARICATA', 'ANNULLATA'] as const)('scansione %s: non si carica', async stato => {
    const { uc, carica } = crea({ riga: riga({ stato, file: Buffer.alloc(0) }) })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.metadata?.rule).toBe('COPIA_DIFFERITA_NON_CARICABILE')
    expect(carica).not.toHaveBeenCalled()
  })

  it('scansione inesistente (o di un altra azienda): 404', async () => {
    const { uc } = crea({ riga: null })
    const e = (await errore(uc.execute('t1', 'c1'))) as DomainException
    expect(e.code).toBe('NOT_FOUND')
  })

  it('riprova da IN_ERRORE: carica di nuovo', async () => {
    const { uc, carica } = crea({ riga: riga({ stato: 'IN_ERRORE', erroreCodice: 'X' }) })
    await uc.execute('t1', 'c1')
    expect(carica).toHaveBeenCalledTimes(1)
  })
})
