import { createHash } from 'crypto'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { CaricaCopiaCartaceaUseCase, identificativoInvio } from './carica-copia-cartacea.use-case'
import { CopieCartaceeRentriInMemoria } from './copie-cartacee-rentri.in-memoria'
import { eInvioInSospeso, identificativoProvvisorio } from './copie-cartacee-rentri.port'
import { CopieRentriInMemoria } from './copie-rentri.in-memoria'
import { segnaRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import { TenantSenzaCertificatoRentriError } from '../../infrastructure/rentri/rentri-credential.resolver'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'

/** Unitario di `CaricaCopiaCartaceaUseCase` (FIR in viaggio P11): ente e archivi simulati, nessuna rete. */
describe('CaricaCopiaCartaceaUseCase', () => {
  const TENANT = 'tenant-1'
  const PIVA_TENANT = '01234567897'
  const PIVA_PRODUTTORE = '12345678903'
  const SITO = 'OP1234ABC000002-AB0002'
  /** Le conferme di un nuovo invio: unita' non controllate e principale mostrate dalla domanda. */
  const SUL_SITO = { nonVerificate: [SITO], principale: SITO, invioInSospeso: '' }
  const NUMERO = 'BCDFG000001BC'
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione')])
  const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpg')])

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function fir(opzioni: { trasportatorePiva?: string; stato?: any } = {}): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatore: {
        ragioneSociale: 'Trasporti SRL',
        partitaIva: opzioni.trasportatorePiva ?? PIVA_TENANT,
      },
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(NUMERO)
    if (opzioni.stato) f.applyRentriStato(opzioni.stato)
    return f
  }

  function costruisci(
    f: FIR | null,
    opzioni: {
      moduli?: string[]
      /** FIR di continuita': il numero vidimato non e' in rentriNumeroFir, si trova solo per id. */
      soloPerId?: boolean
      /** FIR che hanno consumato il numero vidimato (`rentri_numeri_vidimati`). */
      vidimato?: string[]
      sede?: { numIscrSito: string } | null
      avvio?: any
      esito?: any
      elenco?: any[]
    } = {}
  ) {
    const firRepo = {
      findByRentriNumeroFir: jest.fn().mockResolvedValue(opzioni.soloPerId ? null : f),
      findById: jest.fn().mockResolvedValue(f),
    }
    const client = {
      caricaCopiaCartacea: jest.fn(),
      attendiEsitoCaricamento: jest.fn(),
      elencaCopieCartaceeCaricate: jest
        .fn()
        .mockResolvedValue({ risultati: opzioni.elenco ?? [], paging: {} }),
    }
    if (opzioni.avvio instanceof Error) client.caricaCopiaCartacea.mockRejectedValue(opzioni.avvio)
    else client.caricaCopiaCartacea.mockResolvedValue(opzioni.avvio ?? { transazioneId: 'tx-1' })
    if (opzioni.esito instanceof Error)
      client.attendiEsitoCaricamento.mockRejectedValue(opzioni.esito)
    else
      client.attendiEsitoCaricamento.mockResolvedValue(
        opzioni.esito ?? { errore: false, esito: { identificativo: 'cart-1' } }
      )
    const cartacee = new CopieCartaceeRentriInMemoria()
    const digitali = new CopieRentriInMemoria()
    const unita = {
      getPrincipale: jest
        .fn()
        .mockResolvedValue(opzioni.sede === undefined ? { numIscrSito: SITO } : opzioni.sede),
      listForTenant: jest.fn().mockResolvedValue([{ numIscrSito: SITO, attiva: true }]),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(opzioni.moduli ?? ['rentri']) }
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue((opzioni.vidimato ?? []).map(firId => ({ firId }))),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: PIVA_TENANT }),
      },
      activityLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    }
    const uc = new CaricaCopiaCartaceaUseCase(
      firRepo as any,
      client as any,
      cartacee,
      digitali,
      unita as any,
      moduli as any,
      prisma as any,
      logger,
      { intervalloMs: 1, maxTentativi: 2 }
    )
    return { uc, client, cartacee, digitali, firRepo, unita, audit: prisma.activityLog.create }
  }

  const comando = (extra: Record<string, unknown> = {}) => ({
    tenantId: TENANT,
    file: { nomeFile: 'scansione.pdf', contenuto: PDF, mimeDichiarato: 'application/pdf' },
    numeroFir: NUMERO,
    dataEmissione: new Date('2026-11-20T00:00:00Z'),
    produttore: { codiceFiscale: PIVA_PRODUTTORE, denominazione: 'Produttore SRL' },
    ...extra,
  })

  it('carica la scansione, attende l esito e registra la copia CARICATA senza il file', async () => {
    const { uc, client, cartacee } = costruisci(fir())
    const esito = await uc.execute(
      comando({ trasportatori: [{ codiceFiscale: PIVA_TENANT, denominazione: 'Trasporti SRL' }] })
    )
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    const [sito, corpo] = client.caricaCopiaCartacea.mock.calls[0]
    expect(sito).toBe(SITO)
    expect(corpo).toMatchObject({
      nome_file: 'scansione.pdf',
      mime: 'application/pdf',
      numero_fir: NUMERO,
      data_emissione: '2026-11-20T00:00:00.000Z',
      produttore: { codice_fiscale: PIVA_PRODUTTORE, denominazione: 'Produttore SRL' },
      trasportatori: [{ codice_fiscale: PIVA_TENANT }],
    })
    expect(Buffer.from(corpo.file_content, 'base64').equals(PDF)).toBe(true)
    expect(esito.giaPresente).toBe(false)
    expect(esito.copia).toMatchObject({
      verso: 'CARICATA',
      ruolo: 'TRASPORTATORE',
      stato: 'CARICATA',
      identificativoEnte: 'cart-1',
      numIscrSito: SITO,
      mime: 'application/pdf',
      dimensioneByte: PDF.length,
    })
    expect(esito.copia.firId).not.toBeNull()
    expect(esito.copia.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(cartacee.righe).toHaveLength(1)
    // Il file non e' nel registro ne' nei log.
    expect(JSON.stringify(cartacee.righe)).not.toContain(PDF.toString('base64'))
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(PDF.toString('base64'))
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(PIVA_PRODUTTORE)
  })

  it('accetta un FIR che non e in WasteFlow: la riga ha firId nullo', async () => {
    const { uc, cartacee } = costruisci(null)
    const esito = await uc.execute(comando())
    expect(esito.copia.firId).toBeNull()
    expect(cartacee.righe[0].firId).toBeNull()
  })

  describe('dopo il cambio della sede principale', () => {
    const NUOVA = 'OP1234ABC000003-AB0003'
    const SULLA_NUOVA = { nonVerificate: [SITO], principale: NUOVA, invioInSospeso: '' }

    async function incertaSullaSedeDiPrima() {
      const prova = costruisci(fir(), { avvio: Object.assign(new Error('boom'), { status: 500 }) })
      await prova.uc.execute(comando()).catch(() => undefined)
      prova.cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
      SULLA_NUOVA.invioInSospeso = identificativoInvio(prova.cartacee.righe[0])
      prova.unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })
      prova.client.caricaCopiaCartacea.mockResolvedValue({ transazioneId: 'tx-2' })
      prova.client.caricaCopiaCartacea.mockClear()
      return prova
    }

    it('la copia incerta si cerca sulla sua sede: se c’è, si chiede e non si invia', async () => {
      const { uc, client } = await incertaSullaSedeDiPrima()
      client.elencaCopieCartaceeCaricate.mockImplementation(async (s: string) => ({
        risultati: s === SITO ? [{ numero_fir: NUMERO, identificativo: 'copia-A' }] : [],
        paging: {},
      }))

      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('riconosciuta, la copia resta della sede su cui è stata trovata', async () => {
      const { uc, client } = await incertaSullaSedeDiPrima()
      client.elencaCopieCartaceeCaricate.mockImplementation(async (s: string) => ({
        risultati: s === SITO ? [{ numero_fir: NUMERO, identificativo: 'copia-A' }] : [],
        paging: {},
      }))

      const esito = await uc.execute(
        comando({ conferma: { userId: 'u-1', copiaRiconosciuta: 'copia-A' } })
      )

      expect(esito.copia).toMatchObject({ identificativoEnte: 'copia-A', numIscrSito: SITO })
    })

    const rifiutaLaVecchia = (client: any, status = 403) =>
      client.elencaCopieCartaceeCaricate.mockImplementation(async (s: string) => {
        if (s === SITO) throw Object.assign(new Error('x'), { status })
        return { risultati: [], paging: {} }
      })

    it.each([403, 404])(
      'l’ente risponde %s sulla sede di prima: senza conferma non parte nulla e si legge cosa fare',
      async status => {
        const { uc, client } = await incertaSullaSedeDiPrima()
        rifiutaLaVecchia(client, status)

        const e = await uc.execute(comando()).catch(x => x)

        expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
        expect(e.metadata.details).toContain(SITO)
        expect(e.metadata.details).toContain(NUOVA)
        expect(e.metadata.details).toContain('due volte')
        expect(e.metadata.details).toContain('portale RENTRI')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      }
    )

    it('con la conferma la copia parte dalla principale, con utente e audit', async () => {
      const { uc, client, audit } = await incertaSullaSedeDiPrima()
      rifiutaLaVecchia(client)

      const esito = await uc.execute(
        comando({ conferma: { userId: 'u-1', doppioneConfermato: SULLA_NUOVA } })
      )

      expect(client.caricaCopiaCartacea.mock.calls[0][0]).toBe(NUOVA)
      expect(esito.copia).toMatchObject({ numIscrSito: NUOVA })
      expect(audit).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u-1',
          action: 'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
          metadata: expect.objectContaining({ unitaLocaliNonVerificate: [SITO] }),
        }),
      })
    })

    it('sede di prima rifiutata: il testo dice che cosa non si può leggere e di quale unità', async () => {
      const { uc, client } = await incertaSullaSedeDiPrima()
      rifiutaLaVecchia(client)

      const e = await uc.execute(comando()).catch(x => x)

      expect(e.metadata.details).toContain(
        `l’ente non permette di leggere le copie dell’unità locale ${SITO}`
      )
      expect(e.metadata.details).toContain('non si può sapere se la copia è arrivata')
      expect(e.metadata.details).not.toContain('la rifiuta')
    })

    it('sede di prima non più attiva: si chiede conferma anche se l’elenco risponde', async () => {
      const { uc, client, unita } = await incertaSullaSedeDiPrima()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])

      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('sede non più attiva ed elenco vuoto: il testo non dice che non si può controllare', async () => {
      const { uc, unita } = await incertaSullaSedeDiPrima()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])

      const e = await uc.execute(comando()).catch(x => x)

      expect(e.metadata.details).toContain('non risulta alcuna copia')
      expect(e.metadata.details).not.toContain('non si può controllare')
      expect(e.metadata.details).toContain('due volte')
    })

    it('copia trovata ed esclusa con una sede rifiutata: avviso della copia in più e audit', async () => {
      const { uc, client, audit } = await incertaSullaSedeDiPrima()
      client.elencaCopieCartaceeCaricate.mockImplementation(async (s: string) => {
        if (s === SITO) throw Object.assign(new Error('x'), { status: 403 })
        return { risultati: [{ numero_fir: NUMERO, identificativo: 'fuori-1' }], paging: {} }
      })

      const e = await uc
        .execute(comando({ conferma: { userId: 'u-1', copieEscluse: ['fuori-1'] } }))
        .catch(x => x)

      expect(e.metadata.details).toContain('copia in più')
      expect(e.metadata.details).toContain(SITO)
      expect(e.metadata.conferma).toEqual(SULLA_NUOVA)
      expect(audit).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'RENTRI_COPIA_CARTACEA_NON_RICONOSCIUTA' }),
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('un rifiuto certo dalla principale rimette anche la sede del tentativo di prima', async () => {
      const { uc, client, cartacee } = await incertaSullaSedeDiPrima()
      rifiutaLaVecchia(client)
      client.caricaCopiaCartacea.mockRejectedValue(Object.assign(new Error('bad'), { status: 400 }))

      await uc
        .execute(comando({ conferma: { userId: 'u-1', doppioneConfermato: SULLA_NUOVA } }))
        .catch(x => x)

      expect(client.caricaCopiaCartacea.mock.calls[0][0]).toBe(NUOVA)
      // Resta senza esito solo il tentativo di prima, sulla sua sede; quello rifiutato e' una riga libera.
      expect(cartacee.righe.filter(r => r.caricataIl).map(r => r.numIscrSito)).toEqual([SITO])
      expect(cartacee.righe.filter(r => !r.caricataIl).map(r => r.numIscrSito)).toEqual([NUOVA])
    })

    it('un 5xx sulla sede di prima blocca anche con la conferma', async () => {
      const { uc, client } = await incertaSullaSedeDiPrima()
      rifiutaLaVecchia(client, 503)

      await expect(
        uc.execute(comando({ conferma: { userId: 'u-1', doppioneConfermato: SULLA_NUOVA } }))
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE' } })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('un secondo invio incerto, dalla principale, non fa dimenticare la sede del primo', async () => {
      const { uc, client, cartacee } = await incertaSullaSedeDiPrima()
      rifiutaLaVecchia(client)
      client.caricaCopiaCartacea.mockRejectedValue(
        Object.assign(new Error('boom'), { status: 500 })
      )
      await uc
        .execute(comando({ conferma: { userId: 'u-1', doppioneConfermato: SULLA_NUOVA } }))
        .catch(x => x)
      for (const r of cartacee.righe) r.caricataIl = new Date(Date.now() - 11 * 60_000)
      // La sede di prima torna leggibile e mostra la copia arrivata col primo invio.
      client.elencaCopieCartaceeCaricate.mockImplementation(async (s: string) => ({
        risultati: s === SITO ? [{ numero_fir: NUMERO, identificativo: 'copia-A' }] : [],
        paging: {},
      }))

      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' },
      })

      const esito = await uc.execute(
        comando({ conferma: { userId: 'u-1', copiaRiconosciuta: 'copia-A' } })
      )
      expect(esito.copia).toMatchObject({ identificativoEnte: 'copia-A', numIscrSito: SITO })
      // La riga del tentativo di A diventa quella riconosciuta; resta solo quella di B senza esito.
      expect(cartacee.righe.map(r => r.numIscrSito).sort()).toEqual([SITO, NUOVA])
    })

    it('tre unità locali: un invio non sovrascrive il tentativo incerto di un’altra', () => {
      const sha256 = 'c'.repeat(64)
      const righe: Parameters<typeof identificativoProvvisorio>[0][number][] = []
      const prenota = (numIscrSito: string) => {
        const identificativoEnte = identificativoProvvisorio(righe, {
          sha256,
          numeroFir: NUMERO,
          numIscrSito,
        })
        const riga = righe.find(r => r.identificativoEnte === identificativoEnte)
        if (riga) Object.assign(riga, { numIscrSito, caricataIl: new Date() })
        else righe.push({ identificativoEnte, sha256, numIscrSito, caricataIl: new Date() })
        return identificativoEnte
      }
      const A = prenota(SITO)
      prenota(NUOVA)
      righe[1].caricataIl = null // rifiutato: riga libera
      const C = prenota('OP1234ABC000004-AB0004')
      const B = prenota(NUOVA)

      expect(new Set([A, B, C]).size).toBe(3)
      expect(righe.map(r => r.numIscrSito).sort()).toEqual(
        [SITO, NUOVA, 'OP1234ABC000004-AB0004'].sort()
      )
    })

    it('il nuovo invio confermato parte dalla sede del tentativo incerto', async () => {
      const { uc, client } = await incertaSullaSedeDiPrima()

      const esito = await uc.execute(
        comando({ conferma: { userId: 'u-1', doppioneConfermato: SULLA_NUOVA } })
      )

      expect(client.caricaCopiaCartacea.mock.calls[0][0]).toBe(SITO)
      expect(esito.copia).toMatchObject({ numIscrSito: SITO })
    })
  })

  it('l’ente rifiuta l’unità locale principale: si legge quale, perché la copia non parte e cosa fare', async () => {
    const { uc, client } = costruisci(fir())
    client.elencaCopieCartaceeCaricate.mockRejectedValue(
      Object.assign(new Error('forbidden'), { status: 403 })
    )

    const e = await uc.execute(comando()).catch(x => x)

    expect(e.metadata.rule).toBe('COPIA_CARTACEA_NON_CONSENTITA')
    expect(e.metadata.details).toContain(SITO)
    expect(e.metadata.details).toContain('non si invia')
    expect(e.metadata.details).toContain('portale RENTRI')
    expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
  })

  it.each([400, 422])(
    'elenco della principale rifiutato con %s: si chiede, e con la conferma parte',
    async status => {
      const { uc, client } = costruisci(fir())
      client.elencaCopieCartaceeCaricate.mockRejectedValue(
        Object.assign(new Error('x'), { status })
      )

      const e = await uc.execute(comando()).catch(x => x)

      expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
      expect(e.metadata.details).toContain('non si può sapere')
      expect(e.metadata.details).not.toContain('rimasto senza esito')
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      const r = await uc.execute(
        comando({ conferma: { userId: 'u1', doppioneConfermato: SUL_SITO } })
      )
      expect(r.giaPresente).toBe(false)
    }
  )

  it('elenco con 401 (nostro certificato o token): blocco anche con la conferma', async () => {
    const { uc, client } = costruisci(fir())
    client.elencaCopieCartaceeCaricate.mockRejectedValue(
      Object.assign(new Error('x'), { status: 401 })
    )

    const e = await uc
      .execute(comando({ conferma: { userId: 'u1', doppioneConfermato: SUL_SITO } }))
      .catch(x => x)

    expect(e).toBeDefined()
    expect(e.metadata?.rule).not.toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
    expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
  })

  it('la stessa scansione per lo stesso FIR non si ricarica', async () => {
    const { uc, client } = costruisci(fir())
    await uc.execute(comando())
    const seconda = await uc.execute(comando())
    expect(seconda.giaPresente).toBe(true)
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
  })

  it('un altra scansione dello stesso FIR si carica solo con la conferma dedicata', async () => {
    const { uc, client, audit } = costruisci(fir())
    await uc.execute(comando())
    const file = { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' }
    for (const conferma of [undefined, { userId: 'u1', doppioneConfermato: SUL_SITO }]) {
      const e = await uc.execute(comando({ file, conferma })).catch(x => x)
      expect(e.metadata.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
      expect(e.metadata.details).toContain('altro file')
      expect(e.metadata.details).not.toContain('scansione salvata')
    }
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    expect(audit).not.toHaveBeenCalled()
    const r = await uc.execute(
      comando({ file, conferma: { userId: 'u1', ancheSeRegistrata: true } })
    )
    expect(r.giaPresente).toBe(false)
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
    expect(audit).toHaveBeenCalledTimes(1)
  })

  it('stesso file registrato senza sapere da dove viene: si chiede, il FIR si ricollega, con la conferma parte', async () => {
    const f = fir()
    const { uc, client, cartacee } = costruisci(f)
    await uc.execute(comando())
    Object.assign(cartacee.righe[0], { provenienza: null, firId: null })
    const e = await uc.execute(comando()).catch(x => x)
    expect(e.metadata.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
    expect(e.metadata.details).toContain('non è certo')
    expect(e.metadata.details).not.toContain('riconosciuto')
    expect(cartacee.righe[0].firId).toBe(f.id)
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    client.attendiEsitoCaricamento.mockResolvedValue({
      errore: false,
      esito: { identificativo: 'cart-2' },
    })
    await uc.execute(comando({ conferma: { userId: 'u1', ancheSeRegistrata: true } }))
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
  })

  describe('condizioni del contratto, prima di qualunque chiamata all ente', () => {
    async function rifiutata(c: Record<string, unknown>, regola: string, f: FIR | null = fir()) {
      const { uc, client } = costruisci(f)
      await expect(uc.execute(comando(c) as any)).rejects.toMatchObject({
        metadata: { rule: regola },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    }

    it('file vuoto', () =>
      rifiutata(
        { file: { nomeFile: 'a.pdf', contenuto: Buffer.alloc(0) } },
        'COPIA_CARTACEA_FILE_VUOTO'
      ))

    it('oltre 5 MB', () =>
      rifiutata(
        {
          file: {
            nomeFile: 'a.pdf',
            contenuto: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)]),
          },
        },
        'COPIA_CARTACEA_FILE_TROPPO_GRANDE'
      ))

    it('esattamente 5 MB e accettato', async () => {
      const { uc, client } = costruisci(fir())
      const esatto = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024 - 5)])
      await uc.execute(comando({ file: { nomeFile: 'a.pdf', contenuto: esatto } }))
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('tipo riconosciuto dai magic bytes, non dal nome: un eseguibile .pdf non passa', () =>
      rifiutata(
        { file: { nomeFile: 'virus.pdf', contenuto: Buffer.from('MZ\x90\x00eseguibile') } },
        'COPIA_CARTACEA_TIPO_NON_AMMESSO'
      ))

    it('tipo dichiarato diverso dal contenuto', () =>
      rifiutata(
        { file: { nomeFile: 'a.png', contenuto: PDF, mimeDichiarato: 'image/png' } },
        'COPIA_CARTACEA_TIPO_NON_AMMESSO'
      ))

    it('numero FIR fuori formato', () =>
      rifiutata({ numeroFir: 'ABC123' }, 'COPIA_CARTACEA_DATI_NON_VALIDI'))

    it('data di emissione futura', () =>
      rifiutata(
        { dataEmissione: new Date(Date.now() + 86_400_000) },
        'COPIA_CARTACEA_DATI_NON_VALIDI'
      ))

    it('produttore con codice fiscale non valido', () =>
      rifiutata(
        { produttore: { codiceFiscale: '12345678900', denominazione: 'X' } },
        'COPIA_CARTACEA_DATI_NON_VALIDI'
      ))

    it('produttore senza denominazione', () =>
      rifiutata(
        { produttore: { codiceFiscale: PIVA_PRODUTTORE, denominazione: '  ' } },
        'COPIA_CARTACEA_DATI_NON_VALIDI'
      ))

    it('note oltre 500 caratteri', () =>
      rifiutata({ note: 'x'.repeat(501) }, 'COPIA_CARTACEA_DATI_NON_VALIDI'))

    it('azienda fra i trasportatori del FIR locale? no: la copia la carica il trasportatore', () =>
      rifiutata(
        {},
        'COPIA_CARTACEA_SOLO_TRASPORTATORE',
        fir({ trasportatorePiva: PIVA_PRODUTTORE })
      ))

    it('copia digitale gia caricata con FIR accettato per intero', async () => {
      const f = fir({ stato: 'Accettato' })
      const { uc, client, digitali } = costruisci(f)
      await digitali.registra(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        ruolo: 'DESTINATARIO',
        stato: 'CARICATA',
        identificativoEnte: 'dig-1',
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DIGITALE_GIA_CARICATA' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('FIR accettato parzialmente con copia digitale: la cartacea e ammessa', async () => {
      const f = fir({ stato: 'RespintoAccettatoParzialmente' })
      const { uc, client, digitali } = costruisci(f)
      await digitali.registra(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        ruolo: 'DESTINATARIO',
        stato: 'CARICATA',
        identificativoEnte: 'dig-1',
      })
      await uc.execute(comando())
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('modulo RENTRI non attivo', async () => {
      const { uc, client } = costruisci(fir(), { moduli: [] })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'MODULO_NON_ATTIVO' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('unita locale non configurata', async () => {
      const { uc, client } = costruisci(fir(), { sede: null })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'UNITA_LOCALE_MANCANTE' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('FIR bloccato all invio (importato non riconciliato)', async () => {
      const f = fir()
      jest.spyOn(f, 'bloccatoInvio', 'get').mockReturnValue(true)
      const { uc, client } = costruisci(f)
      await expect(uc.execute(comando())).rejects.toBeDefined()
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })
  })

  describe('risposte dell ente', () => {
    it('400 sul POST: 409 col motivo dell ente, senza registrare', async () => {
      const errore = Object.assign(new Error('bad'), {
        status: 400,
        problemTitle: 'Vidimazione annullata',
        problemDetail: 'Il numero e annullato',
      })
      const { uc, cartacee } = costruisci(fir(), { avvio: errore })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE' },
      })
      expect(cartacee.righe.filter(eInvioInSospeso)).toHaveLength(0)
    })

    it('403/404: non consentita', async () => {
      const { uc } = costruisci(fir(), { avvio: new RentriApiError(404, 'x', 'y', false) })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_CONSENTITA' },
      })
    })

    it('esito asincrono con errore: motivi dell ente', async () => {
      const { uc } = costruisci(fir(), {
        esito: { errore: true, validazione: [{ campo: 'produttore', codice_messaggio: 'CF_KO' }] },
      })
      const e = await uc.execute(comando()).catch(x => x)
      expect(e).toBeInstanceOf(DomainException)
      expect(e.metadata.rule).toBe('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
      expect(e.metadata.details).toContain('produttore CF_KO')
    })

    it('polling non concluso: errore chiaro, riga provvisoria', async () => {
      const { uc, cartacee } = costruisci(fir(), {
        esito: new PollingNonConclusoError('(2) in attesa'),
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
      })
      expect(cartacee.righe).toHaveLength(1)
      expect(cartacee.righe[0].identificativoEnte).toMatch(/^incerta:/)
    })

    it('5xx sul POST: un solo POST, riga provvisoria; il nuovo tentativo non ripete il POST', async () => {
      const errore = Object.assign(new Error('Bad Gateway'), { status: 502 })
      const { uc, client, cartacee } = costruisci(fir(), { avvio: errore })
      await expect(uc.execute(comando())).rejects.toMatchObject({ status: 502 })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      expect(cartacee.righe).toHaveLength(1)
      expect(cartacee.righe[0].identificativoEnte).toMatch(/^incerta:/)
      // L'ente non mostra ancora la copia e il tentativo e' recente: niente secondo POST.
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
      })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      // Quando l'ente la mostra (e il margine e' passato) lo si chiede: se e' quella, prende il posto della provvisoria.
      cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
      client.elencaCopieCartaceeCaricate.mockResolvedValue({
        risultati: [
          { identificativo: 'vero-1', numero_fir: NUMERO, data_emissione: '2026-11-20T00:00:00Z' },
        ],
        paging: {},
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' },
      })
      const esito = await uc.execute(
        comando({ conferma: { userId: 'u1', copiaRiconosciuta: 'vero-1' } })
      )
      expect(esito).toMatchObject({ giaPresente: true, copia: { identificativoEnte: 'vero-1' } })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      expect(cartacee.righe).toHaveLength(1)
    })

    describe('messaggi con un invio in sospeso', () => {
      const dettagli = (e: any) => e.metadata.details as string

      it('stesso file e altro file: messaggi distinti, con nome del file e ora da cui riprovare', async () => {
        const { uc, cartacee } = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await uc.execute(comando()).catch(() => undefined)
        cartacee.righe[0].caricataIl = new Date(Date.now() - 60_000)
        const ora = new Date(
          Math.ceil((Date.now() + 9 * 60_000 - 50) / 60_000) * 60_000
        ).toLocaleTimeString('it-IT', {
          timeZone: 'Europe/Rome',
          hour: '2-digit',
          minute: '2-digit',
        })
        const stesso = dettagli(await uc.execute(comando()).catch(x => x))
        expect(stesso).toContain('Questa scansione')
        expect(stesso).toContain(`dopo le ${ora}`)
        const altro = dettagli(
          await uc
            .execute(
              comando({ file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' } })
            )
            .catch(x => x)
        )
        expect(altro).toContain('un altro file («scansione.pdf»)')
        expect(altro).toContain(`dopo le ${ora}`)
      })

      it('elenco dell ente non leggibile: messaggio proprio, nessun POST', async () => {
        const { uc, client } = costruisci(fir())
        client.elencaCopieCartaceeCaricate.mockRejectedValue(
          Object.assign(new Error('x'), { status: 503 })
        )
        const e = await uc.execute(comando()).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_ELENCO_NON_LEGGIBILE')
        expect(dettagli(e)).toContain('non mostra in questo momento')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })
    })

    it('termine passato prima di partire (coda verso l ente): 409 comprensibile e prenotazione libera', async () => {
      const { uc, client, cartacee } = costruisci(fir())
      client.caricaCopiaCartacea.mockRejectedValue(
        segnaRichiestaNonPartita(new PollingNonConclusoError('entro il termine'))
      )
      const e = await uc.execute(comando()).catch(x => x)
      expect(e.metadata).toMatchObject({
        rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
        details: expect.stringContaining('non è partita'),
      })
      expect(cartacee.righe.filter(eInvioInSospeso)).toHaveLength(0)
    })

    it('POST e attesa dell esito finiscono prima che la prenotazione scada', async () => {
      const { uc, client, cartacee } = costruisci(fir())
      await uc.execute(comando())
      const presa = cartacee.righe[0].caricataIl as Date
      const entroPost = client.caricaCopiaCartacea.mock.calls[0][2].entro
      const entroEsito = client.attendiEsitoCaricamento.mock.calls[0][1].entro
      expect(entroPost).toBe(entroEsito)
      expect(entroEsito - presa.getTime()).toBeLessThanOrEqual(8 * 60_000)
      expect(entroEsito).toBeGreaterThan(Date.now())
    })

    it('429/423 non sono stati elaborati: nessuna riga provvisoria', async () => {
      const { uc, cartacee } = costruisci(fir(), {
        avvio: Object.assign(new Error('troppe richieste'), { status: 429 }),
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({ status: 429 })
      expect(cartacee.righe.filter(eInvioInSospeso)).toHaveLength(0)
    })

    it.each([403, 404, 423, 429])(
      'POST accettato e poi %s leggendo l esito: non e un rifiuto, il nuovo tentativo non ripete il POST',
      async status => {
        const { uc, client, cartacee } = costruisci(fir(), {
          esito: Object.assign(new Error('x'), { status }),
        })
        for (let i = 0; i < 2; i++) {
          await expect(uc.execute(comando())).rejects.toMatchObject({
            metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
          })
        }
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
        expect(cartacee.righe).toHaveLength(1)
      }
    )

    describe('margine passato ed elenco dell ente vuoto: decide una persona', () => {
      const altroFile = { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' }
      const nuovoInvio = { conferma: { userId: 'u1', doppioneConfermato: { ...SUL_SITO } } }

      /** Un primo invio dall'esito incerto, partito `minuti` fa. */
      async function dopoUnEsitoIncerto(minuti = 11) {
        const s = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await s.uc.execute(comando()).catch(() => undefined)
        const [riga] = s.cartacee.righe
        riga.caricataIl = riga.rilevataIl = new Date(Date.now() - minuti * 60_000)
        nuovoInvio.conferma.doppioneConfermato.invioInSospeso = identificativoInvio(riga)
        s.client.caricaCopiaCartacea.mockClear()
        s.client.caricaCopiaCartacea.mockResolvedValue({ transazioneId: 'tx-2' })
        return s
      }

      it.each([
        ['lo stesso file', {}],
        ['un altro file', { file: altroFile }],
      ])('%s senza conferma: 409 dedicato, nessun POST, nessun audit', async (_n, extra) => {
        const { uc, client, cartacee, audit } = await dopoUnEsitoIncerto()
        const prima = JSON.stringify(cartacee.righe)
        const e = await uc.execute(comando(extra)).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
        expect(e.metadata.details).toContain('«scansione.pdf»')
        expect(e.metadata.details).toContain('due volte')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(audit).not.toHaveBeenCalled()
        expect(JSON.stringify(cartacee.righe)).toBe(prima)
      })

      it.each([
        ['lo stesso file', {}],
        ['un altro file', { file: altroFile }],
      ])('%s con la conferma: un POST solo e la conferma nell audit', async (_n, extra) => {
        const { uc, client, audit } = await dopoUnEsitoIncerto()
        const r = await uc.execute(comando({ ...extra, ...nuovoInvio }))
        expect(r.giaPresente).toBe(false)
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
        expect(audit).toHaveBeenCalledTimes(1)
        const { data } = audit.mock.calls[0][0]
        expect(data).toMatchObject({
          tenantId: TENANT,
          userId: 'u1',
          firId: r.copia.firId,
          action: 'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
          metadata: { numeroFir: NUMERO },
        })
        expect(JSON.stringify(data)).not.toContain(PIVA_PRODUTTORE)
        expect(JSON.stringify(data)).not.toContain('.pdf')
        expect(audit.mock.invocationCallOrder[0]).toBeLessThan(
          client.caricaCopiaCartacea.mock.invocationCallOrder[0]
        )
      })

      it('entro il margine la conferma non basta: si aspetta', async () => {
        const { uc, client, audit } = await dopoUnEsitoIncerto(5)
        await expect(uc.execute(comando(nuovoInvio))).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
        })
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(audit).not.toHaveBeenCalled()
      })

      it('due conferme insieme: un POST solo', async () => {
        const { uc, client } = await dopoUnEsitoIncerto()
        await Promise.allSettled([uc.execute(comando(nuovoInvio)), uc.execute(comando(nuovoInvio))])
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('primo invio certamente non partito: nessuna conferma da chiedere, nessun audit', async () => {
        const { uc, client, audit } = costruisci(fir(), {
          avvio: Object.assign(new Error('bad'), { status: 400 }),
        })
        await uc.execute(comando()).catch(() => undefined)
        client.caricaCopiaCartacea.mockResolvedValue({ transazioneId: 'tx-2' })
        expect((await uc.execute(comando())).giaPresente).toBe(false)
        expect(audit).not.toHaveBeenCalled()
      })

      it('audit non scrivibile: non si invia e la richiesta si puo ripetere', async () => {
        const { uc, client, cartacee, audit } = await dopoUnEsitoIncerto()
        audit.mockRejectedValueOnce(new Error('database'))
        const partito = cartacee.righe[0].caricataIl
        await expect(uc.execute(comando(nuovoInvio))).rejects.toThrow('database')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        // Il primo invio resta in sospeso con la sua data: non e' diventato «certamente non partito».
        expect(cartacee.righe[0].caricataIl).toEqual(partito)
        expect((await uc.execute(comando(nuovoInvio))).giaPresente).toBe(false)
      })
    })

    describe('errore nostro prima del POST', () => {
      const senzaCertificato = () =>
        segnaRichiestaNonPartita(new (TenantSenzaCertificatoRentriError as any)())
      const inSospeso = (c: CopieCartaceeRentriInMemoria) => c.righe.filter(eInvioInSospeso)

      it('il POST non parte: la prenotazione si libera e il secondo tentativo da lo stesso errore', async () => {
        const { uc, client, cartacee } = costruisci(fir(), { avvio: senzaCertificato() })
        for (let i = 0; i < 2; i++) {
          await expect(uc.execute(comando())).rejects.toBeInstanceOf(
            TenantSenzaCertificatoRentriError
          )
          expect(inSospeso(cartacee)).toHaveLength(0)
        }
        client.caricaCopiaCartacea.mockClear()
        client.caricaCopiaCartacea.mockResolvedValue({ transazioneId: 'tx-1' })
        expect(await uc.execute(comando())).toMatchObject({ giaPresente: false })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('senza certificato non si legge neanche l elenco: errore vero, nessuna prenotazione', async () => {
        const { uc, client, cartacee } = costruisci(fir())
        client.elencaCopieCartaceeCaricate.mockRejectedValueOnce(senzaCertificato())
        await expect(uc.execute(comando())).rejects.toBeInstanceOf(
          TenantSenzaCertificatoRentriError
        )
        expect(cartacee.righe).toHaveLength(0)
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })

      it('un errore senza status NON segnalato resta incerto', async () => {
        const { uc, cartacee } = costruisci(fir(), { avvio: new Error('chi lo sa') })
        await expect(uc.execute(comando())).rejects.toThrow('chi lo sa')
        expect(inSospeso(cartacee)).toHaveLength(1)
      })
    })

    it.each([401, 413, 415, 422])('%s sul POST: rifiuto certo, si libera', async status => {
      const { uc, client, cartacee } = costruisci(fir(), {
        avvio: Object.assign(new Error('no'), { status }),
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({ status })
      expect(cartacee.righe.filter(eInvioInSospeso)).toHaveLength(0)
      await expect(uc.execute(comando())).rejects.toMatchObject({ status })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
    })

    it('lo stesso file per due FIR: ognuno ha la sua prenotazione', async () => {
      const { uc, client, cartacee } = costruisci(null, {
        avvio: Object.assign(new Error('x'), { status: 502 }),
      })
      for (const numeroFir of [NUMERO, 'BCDFG000002BC']) {
        await uc.execute(comando({ numeroFir })).catch(() => undefined)
      }
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
      expect(cartacee.righe.map(r => r.numeroFir).sort()).toEqual([NUMERO, 'BCDFG000002BC'])
    })

    it('un errore di rete non porta il file con se', async () => {
      const base64 = PDF.toString('base64')
      const axiosLike = Object.assign(new Error('timeout of 30000ms exceeded'), {
        isAxiosError: true,
        code: 'ECONNABORTED',
        config: { data: JSON.stringify({ file_content: base64 }) },
        request: { body: base64 },
      })
      const { uc } = costruisci(fir(), { avvio: axiosLike })
      const e = await uc.execute(comando()).catch(x => x)
      expect(e.code).toBe('ECONNABORTED')
      expect(e.config).toBeUndefined()
      expect(e.request).toBeUndefined()
      expect(JSON.stringify(e)).not.toContain(base64)
    })

    /** Presente prima dell'invio, con un'altra data di emissione: non e' la nostra. */
    const VECCHIA = {
      identificativo: 'vecchia',
      numero_fir: NUMERO,
      data_emissione: '2026-11-01T00:00:00Z',
      data_caricamento: '2026-11-01T00:00:00Z',
    }
    const ESCLUSA = {
      conferma: { userId: 'u1', copieEscluse: ['vecchia'], doppioneConfermato: SUL_SITO },
    }
    /** L'ente mostra la copia nuova solo dopo averla ricevuta, con la data del SUO orologio. */
    function compareDopoIlPost(client: any, dataCaricamento: string | undefined) {
      client.caricaCopiaCartacea.mockImplementation(async () => {
        client.elencaCopieCartaceeCaricate.mockResolvedValue({
          risultati: [
            VECCHIA,
            {
              identificativo: 'nuova',
              numero_fir: NUMERO,
              data_emissione: '2026-11-20T00:00:00Z',
              data_caricamento: dataCaricamento,
            },
          ],
          paging: {},
        })
        return { transazioneId: 'tx-1' }
      })
    }
    const senzaOffset = (d: Date) =>
      d.toLocaleString('sv-SE', { timeZone: 'Europe/Rome' }).replace(' ', 'T')

    it.each([
      [
        'orologio dell ente indietro di 2 minuti',
        () => new Date(Date.now() - 120_000).toISOString(),
      ],
      ['data senza offset (ora di Roma)', () => senzaOffset(new Date())],
      ['data senza offset e 2 minuti indietro', () => senzaOffset(new Date(Date.now() - 120_000))],
      ['data illeggibile', () => 'boh'],
      ['data assente', () => undefined],
    ])(
      'esito senza identificativo, %s: la copia e quella comparsa dopo il POST',
      async (_n, data) => {
        const { uc, client } = costruisci(fir(), {
          esito: { errore: false, esito: {} },
          elenco: [VECCHIA],
        })
        compareDopoIlPost(client, data())
        expect((await uc.execute(comando(ESCLUSA))).copia.identificativoEnte).toBe('nuova')
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      }
    )

    it('dopo il POST compaiono due copie: quale sia la nostra non e certo, nessuna si registra da sola', async () => {
      const { uc, client, cartacee } = costruisci(fir(), { esito: { errore: false, esito: {} } })
      client.caricaCopiaCartacea.mockImplementation(async () => {
        client.elencaCopieCartaceeCaricate.mockResolvedValue({
          risultati: ['una', 'due'].map(identificativo => ({
            identificativo,
            numero_fir: NUMERO,
            data_caricamento: new Date().toISOString(),
          })),
          paging: {},
        })
        return { transazioneId: 'tx-1' }
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_ESITO_ILLEGGIBILE' },
      })
      expect(cartacee.righe.every(eInvioInSospeso)).toBe(true)
      cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
      const e = await uc.execute(comando()).catch(x => x)
      expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
      expect(e.metadata.copie).toHaveLength(2)
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('identificativo dato dall esito: provenienza ESITO_INVIO', async () => {
      const { uc } = costruisci(fir())
      expect((await uc.execute(comando())).copia.provenienza).toBe('ESITO_INVIO')
    })

    it('anche con una copia gia registrata legge l elenco prima del POST', async () => {
      const { uc, client } = costruisci(fir())
      await uc.execute(comando())
      client.attendiEsitoCaricamento.mockResolvedValue({ errore: false, esito: {} })
      // Caricata dal portale prima del secondo invio: non e' la nostra.
      client.elencaCopieCartaceeCaricate.mockResolvedValue({ risultati: [VECCHIA], paging: {} })
      compareDopoIlPost(client, new Date(Date.now() - 120_000).toISOString())
      const esito = await uc.execute(
        comando({
          file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' },
          conferma: { ...ESCLUSA.conferma, ancheSeRegistrata: true },
        })
      )
      expect(esito.copia.identificativoEnte).toBe('nuova')
    })

    describe('copia presso l ente non confermata dal nostro invio: decide una persona', () => {
      const FUORI = {
        identificativo: 'fuori-1',
        numero_fir: NUMERO,
        data_emissione: '2026-11-19T23:00:00Z',
        data_caricamento: '2026-11-21T10:00:00',
        denominazione_caricamento: 'Trasporti SRL',
        codice_fiscale_caricamento: PIVA_TENANT,
        num_iscr_sito_caricamento: SITO,
        produttore: { codice_fiscale: PIVA_PRODUTTORE, denominazione: 'Produttore SRL' },
        note: 'dal portale',
      }
      const elencoEnte = (...risultati: unknown[]) => ({ risultati, paging: {} })
      const scelta = (conferma: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
        comando({ ...extra, conferma: { userId: 'u1', ...conferma } })
      const altroFile = {
        file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' },
      }

      it('senza risposta: 409 con i dati utili, senza codici fiscali; nessun invio e nessuna registrazione', async () => {
        const { uc, client, cartacee, audit } = costruisci(fir(), { elenco: [FUORI] })
        const e = await uc.execute(comando()).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(e.metadata.copie).toEqual([
          {
            identificativo: 'fuori-1',
            dataEmissione: '2026-11-19T23:00:00.000Z',
            caricataIl: '2026-11-21T09:00:00.000Z',
            caricataDa: 'Trasporti SRL',
            unitaLocale: SITO,
            produttore: 'Produttore SRL',
            note: 'dal portale',
          },
        ])
        expect(JSON.stringify(e.metadata)).not.toContain(PIVA_PRODUTTORE)
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(cartacee.righe).toHaveLength(0)
        expect(audit).not.toHaveBeenCalled()
      })

      it.each([
        ['altro produttore', { produttore: { codice_fiscale: '99999999999' } }],
        ['altra data di emissione', { data_emissione: '2026-11-01T00:00:00Z' }],
        ['numero con i separatori', { numero_fir: 'BCDFG 000001-BC' }],
        ['senza date', { data_emissione: null, data_caricamento: 'boh' }],
      ])('%s: si chiede lo stesso', async (_n, over) => {
        const { uc, client } = costruisci(fir(), { elenco: [{ ...FUORI, ...over }] })
        const e = await uc.execute(comando()).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })

      it('anche con un altra copia gia registrata', async () => {
        const { uc, client } = costruisci(fir())
        await uc.execute(comando())
        client.elencaCopieCartaceeCaricate.mockResolvedValue(elencoEnte(FUORI))
        const e = await uc.execute(comando(altroFile)).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('la conferma del nuovo invio non risponde alla domanda «e questa la copia?»', async () => {
        const { uc, client } = costruisci(fir(), { elenco: [FUORI] })
        const e = await uc.execute(scelta({ doppioneConfermato: SUL_SITO })).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })

      it('«e questa»: si registra senza inviare, con la risposta nell audit', async () => {
        const { uc, client, cartacee, audit } = costruisci(fir(), { elenco: [FUORI] })
        const r = await uc.execute(scelta({ copiaRiconosciuta: 'fuori-1' }))
        expect(r).toMatchObject({
          giaPresente: true,
          copia: { identificativoEnte: 'fuori-1', provenienza: 'ELENCO_ENTE' },
        })
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(cartacee.righe).toHaveLength(1)
        // La traccia la scrive il repository, nella stessa transazione della copia.
        expect(audit).not.toHaveBeenCalled()
        expect(cartacee.tracce).toEqual([
          expect.objectContaining({
            userId: 'u1',
            action: 'RENTRI_COPIA_CARTACEA_RICONOSCIUTA',
            metadata: expect.objectContaining({
              numeroFir: NUMERO,
              copiaRiconosciuta: 'fuori-1',
            }),
          }),
        ])
        // Ripetere la stessa risposta (doppio clic) non cambia nulla.
        expect(await uc.execute(scelta({ copiaRiconosciuta: 'fuori-1' }))).toMatchObject({
          giaPresente: true,
        })
        expect(cartacee.tracce).toHaveLength(1)
      })

      it('«non e questa»: audit, poi la conferma del doppione; con quella si invia', async () => {
        const { uc, client, audit } = costruisci(fir(), { elenco: [FUORI] })
        const e = await uc.execute(scelta({ copieEscluse: ['fuori-1'] })).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
        // Senza questa il client non ha nulla da rimandare e non puo' confermare.
        expect(e.metadata.conferma).toEqual({
          nonVerificate: [],
          principale: SITO,
          invioInSospeso: '',
        })
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(audit.mock.calls[0][0].data).toMatchObject({
          action: 'RENTRI_COPIA_CARTACEA_NON_RICONOSCIUTA',
          metadata: { copieEscluse: ['fuori-1'] },
        })
        const r = await uc.execute(
          scelta({ copieEscluse: ['fuori-1'], doppioneConfermato: SUL_SITO })
        )
        expect(r).toMatchObject({ giaPresente: false, copia: { identificativoEnte: 'cart-1' } })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
        expect(audit).toHaveBeenCalledTimes(2)
        expect(audit.mock.calls[1][0].data).toMatchObject({
          action: 'RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO',
          metadata: { copieEscluse: ['fuori-1'] },
        })
      })

      it('«non e questa» con un nostro invio senza esito: l avviso cita anche quello', async () => {
        const { uc, client, cartacee } = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await uc.execute(comando()).catch(() => undefined)
        cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
        client.elencaCopieCartaceeCaricate.mockResolvedValue(elencoEnte(FUORI))
        const e = await uc.execute(scelta({ copieEscluse: ['fuori-1'] })).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
        expect(e.metadata.details).toContain('«scansione.pdf»')
        expect(e.metadata.details).toContain('senza esito')
      })

      it('una copia comparsa dopo la risposta fa rifare la domanda, solo per quella', async () => {
        const { uc, client } = costruisci(fir(), {
          elenco: [FUORI, { ...FUORI, identificativo: 'fuori-2' }],
        })
        const e = await uc
          .execute(scelta({ copieEscluse: ['fuori-1'], doppioneConfermato: SUL_SITO }))
          .catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
        expect(e.metadata.copie.map((c: any) => c.identificativo)).toEqual(['fuori-2'])
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })

      it('la copia indicata non e fra quelle dell ente: 409, nessuna registrazione, nessun invio', async () => {
        const { uc, client, cartacee, audit } = costruisci(fir())
        await expect(uc.execute(scelta({ copiaRiconosciuta: 'inventata' }))).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_SCELTA_NON_VALIDA' },
        })
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        expect(cartacee.righe).toHaveLength(0)
        expect(audit).not.toHaveBeenCalled()
      })

      it('riconosciuta per errore: lo stesso file si puo ancora inviare, con conferma esplicita', async () => {
        const { uc, client } = costruisci(fir(), { elenco: [FUORI] })
        await uc.execute(scelta({ copiaRiconosciuta: 'fuori-1' }))
        const e = await uc.execute(comando()).catch(x => x)
        expect(e.metadata.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
        // La conferma dell'altra domanda non vale per questa.
        const e2 = await uc.execute(scelta({ doppioneConfermato: SUL_SITO })).catch(x => x)
        expect(e2.metadata.rule).toBe('COPIA_DIFFERITA_COPIA_GIA_REGISTRATA')
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
        const r = await uc.execute(scelta({ ancheSeRegistrata: true }))
        expect(r).toMatchObject({
          giaPresente: false,
          copia: { identificativoEnte: 'cart-1', provenienza: 'ESITO_INVIO' },
        })
        // Ora la copia e' certa: nessuna conferma la fa partire di nuovo.
        expect((await uc.execute(scelta({ ancheSeRegistrata: true }))).giaPresente).toBe(true)
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('intanto confermata dal suo vero invio con un altro file: il nostro resta senza esito', async () => {
        const { uc, client, cartacee } = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await uc.execute(comando()).catch(() => undefined)
        cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
        // Fra la lettura dell'elenco e la registrazione l'altra richiesta scrive la sua copia.
        client.elencaCopieCartaceeCaricate.mockImplementationOnce(async () => {
          await cartacee.registra(TENANT, {
            numeroFir: NUMERO,
            verso: 'CARICATA',
            ruolo: 'TRASPORTATORE',
            stato: 'CARICATA',
            identificativoEnte: 'fuori-1',
            sha256: 'e'.repeat(64),
            provenienza: 'ESITO_INVIO',
          })
          return elencoEnte(FUORI)
        })
        client.elencaCopieCartaceeCaricate.mockResolvedValue(elencoEnte(FUORI))
        await expect(uc.execute(scelta({ copiaRiconosciuta: 'fuori-1' }))).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_SCELTA_NON_VALIDA' },
        })
        expect(cartacee.tracce).toEqual([])
        // Non liberato: servono due conferme distinte, per la copia registrata e per il nostro invio senza esito.
        expect(cartacee.righe.filter(eInvioInSospeso)).toHaveLength(1)
        await expect(uc.execute(comando())).rejects.toMatchObject({
          metadata: { rule: 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA' },
        })
        await expect(uc.execute(scelta({ ancheSeRegistrata: true }))).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE' },
        })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('stesso file riconosciuto intanto da un collega: si chiede, non si risponde «gia presente»', async () => {
        const { uc, client, cartacee } = costruisci(fir())
        client.elencaCopieCartaceeCaricate.mockImplementationOnce(async () => {
          await cartacee.registra(TENANT, {
            numeroFir: NUMERO,
            verso: 'CARICATA',
            ruolo: 'TRASPORTATORE',
            stato: 'CARICATA',
            identificativoEnte: 'fuori-1',
            sha256: createHash('sha256').update(comando().file.contenuto).digest('hex'),
            provenienza: 'ELENCO_ENTE',
          })
          return elencoEnte()
        })
        await expect(uc.execute(comando())).rejects.toMatchObject({
          metadata: { rule: 'COPIA_DIFFERITA_COPIA_GIA_REGISTRATA' },
        })
        expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      })

      it('entro il margine non si chiede: l esito del nostro invio puo ancora arrivare', async () => {
        const { uc, client } = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await uc.execute(comando()).catch(() => undefined)
        client.elencaCopieCartaceeCaricate.mockResolvedValue(elencoEnte(FUORI))
        await expect(uc.execute(comando())).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
        })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })
    })

    it('esito senza identificativo: lo cerca fra le copie caricate, la piu recente', async () => {
      const { uc, client } = costruisci(fir(), {
        esito: { errore: false, esito: {} },
        elenco: [VECCHIA],
      })
      compareDopoIlPost(client, new Date().toISOString())
      const esito = await uc.execute(comando(ESCLUSA))
      expect(esito.copia.identificativoEnte).toBe('nuova')
      expect(client.elencaCopieCartaceeCaricate).toHaveBeenCalledWith(
        SITO,
        { numeroFir: NUMERO },
        TENANT
      )
    })

    it('un numero FIR con separatori aggancia il FIR locale e si registra normalizzato', async () => {
      const { uc, firRepo, client, cartacee } = costruisci(fir())
      await uc.execute(comando({ numeroFir: 'bcdfg 000001-bc' }))
      expect(firRepo.findByRentriNumeroFir).toHaveBeenCalledWith(TENANT, NUMERO)
      expect(client.caricaCopiaCartacea.mock.calls[0][1]).toMatchObject({ numero_fir: NUMERO })
      expect(cartacee.righe[0].numeroFir).toBe(NUMERO)
    })

    it('con firId (scansione salvata in continuita) la copia resta legata al FIR senza rentriNumeroFir', async () => {
      const f = fir()
      const { uc, firRepo, cartacee } = costruisci(f, { soloPerId: true })
      const esito = await uc.execute(comando({ firId: f.id }))
      expect(firRepo.findById).toHaveBeenCalledWith(f.id)
      expect(esito.copia.firId).toBe(f.id)
      expect(cartacee.righe[0].firId).toBe(f.id)
    })

    it('caricamento manuale di un FIR di continuita: si aggancia dal numero vidimato consumato', async () => {
      const f = fir()
      const { uc, cartacee } = costruisci(f, { soloPerId: true, vidimato: [f.id] })
      const esito = await uc.execute(comando())
      expect(esito.copia.firId).toBe(f.id)
      expect(cartacee.righe[0].firId).toBe(f.id)
    })

    it('caricamento manuale: i controlli locali valgono anche per il FIR trovato dal numero vidimato', async () => {
      const f = fir({ trasportatorePiva: '99999999990' })
      const { uc, client } = costruisci(f, { soloPerId: true, vidimato: [f.id] })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_SOLO_TRASPORTATORE' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('numero vidimato consumato ma FIR agganciato a un altro formulario: la copia non si lega a quel FIR', async () => {
      const f = fir()
      const { uc, firRepo } = costruisci(f, { soloPerId: true, vidimato: [f.id] })
      const esito = await uc.execute(comando({ numeroFir: 'ZZZZZ000009ZZ' }))
      expect(firRepo.findById).toHaveBeenCalledWith(f.id)
      expect(esito.copia.firId).toBeNull()
    })

    it('numero vidimato consumato da piu FIR (anomalo): nessun aggancio, la copia si carica scollegata', async () => {
      const f = fir()
      const { uc } = costruisci(f, { soloPerId: true, vidimato: [f.id, 'altro'] })
      expect((await uc.execute(comando())).copia.firId).toBeNull()
    })

    it('stessa scansione gia registrata senza FIR: si ricollega, nessuna chiamata all ente', async () => {
      const f = fir()
      const { uc, client, cartacee, firRepo } = costruisci(f, { soloPerId: true })
      const prima = await uc.execute(comando())
      expect(prima.copia.firId).toBeNull()
      firRepo.findByRentriNumeroFir.mockResolvedValue(f)
      const dopo = await uc.execute(comando())
      expect(dopo).toMatchObject({ giaPresente: true, copia: { id: prima.copia.id, firId: f.id } })
      expect(cartacee.righe).toHaveLength(1)
      expect(cartacee.righe[0]).toMatchObject({
        firId: f.id,
        stato: 'CARICATA',
        nomeFile: 'scansione.pdf',
      })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('con firId valgono i controlli locali: azienda non trasportatrice, nessuna chiamata all ente', async () => {
      const f = fir({ trasportatorePiva: '99999999990' })
      const { uc, client } = costruisci(f, { soloPerId: true })
      await expect(uc.execute(comando({ firId: f.id }))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_SOLO_TRASPORTATORE' },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('con firId di un FIR che non esiste nell azienda: errore, nessuna chiamata all ente', async () => {
      const { uc, client } = costruisci(null)
      await expect(uc.execute(comando({ firId: 'manca' }))).rejects.toBeInstanceOf(DomainException)
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('senza identificativo e senza copia fra quelle caricate: errore, nessuna riga', async () => {
      const { uc, cartacee } = costruisci(fir(), { esito: { errore: false, esito: {} } })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_ESITO_ILLEGGIBILE' },
      })
      expect(cartacee.righe).toHaveLength(1) // riga provvisoria
    })
  })

  describe('la conferma del nuovo invio vale solo per cio che la domanda ha mostrato', () => {
    const ALTRA = 'OP1234ABC000009-AB0009'
    const rifiutato = () => Object.assign(new Error('x'), { status: 403 })

    it.each([
      ['il vecchio booleano', { nuovoInvio: true }],
      ['un’altra principale', { doppioneConfermato: { nonVerificate: [SITO], principale: ALTRA } }],
      ['altre unità', { doppioneConfermato: { nonVerificate: [ALTRA], principale: SITO } }],
    ])('%s: si chiede di nuovo, con unità e principale', async (_, risposta) => {
      const { uc, client, audit } = costruisci(fir())
      client.elencaCopieCartaceeCaricate.mockRejectedValue(
        Object.assign(new Error('x'), { status: 400 })
      )

      const e = await uc.execute(comando({ conferma: { userId: 'u1', ...risposta } })).catch(x => x)

      expect(e.metadata).toMatchObject({
        rule: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
        conferma: { nonVerificate: [SITO], principale: SITO },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      expect(audit).not.toHaveBeenCalled()
    })

    it('invio precedente senza esito: anche quella domanda porta la conferma da rimandare', async () => {
      const { uc, client, cartacee } = costruisci(fir(), { avvio: rifiutato() })
      client.caricaCopiaCartacea.mockRejectedValue(
        Object.assign(new Error('Bad Gateway'), { status: 502 })
      )
      await uc.execute(comando()).catch(() => undefined)
      for (const r of cartacee.righe) r.caricataIl = new Date(Date.now() - 11 * 60_000)
      client.caricaCopiaCartacea.mockClear()

      const e = await uc
        .execute(comando({ conferma: { userId: 'u1', nuovoInvio: true } }))
        .catch(x => x)

      expect(e.metadata).toMatchObject({
        rule: 'COPIA_CARTACEA_POSSIBILE_DOPPIONE',
        conferma: { nonVerificate: [], principale: SITO },
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('un altro invio rimasto senza esito nel frattempo riapre la domanda', async () => {
      const { uc, client, cartacee } = costruisci(fir())
      client.caricaCopiaCartacea.mockRejectedValue(
        Object.assign(new Error('Bad Gateway'), { status: 502 })
      )
      const invecchia = (minuti: number) => {
        for (const r of cartacee.righe) r.caricataIl = new Date(Date.now() - minuti * 60_000)
      }
      const chiedi = (mostrata?: object) =>
        uc
          .execute(comando({ conferma: { userId: 'u1', doppioneConfermato: mostrata as never } }))
          .catch(x => x)
      await uc.execute(comando()).catch(() => undefined)
      invecchia(30)
      const prima = (await chiedi()).metadata.conferma
      expect(prima.invioInSospeso).toEqual(expect.any(String))
      expect(prima.invioInSospeso).not.toBe('')
      // Qualcuno conferma e invia: ancora nessun esito.
      await chiedi(prima)
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
      invecchia(11)

      const e = await chiedi(prima)

      expect(e.metadata.rule).toBe('COPIA_CARTACEA_POSSIBILE_DOPPIONE')
      expect(e.metadata.conferma.invioInSospeso).not.toBe(prima.invioInSospeso)
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(2)
    })

    it('conferma senza l’invio in sospeso mostrato: si chiede di nuovo', async () => {
      const { uc, client } = costruisci(fir())
      client.elencaCopieCartaceeCaricate.mockRejectedValue(
        Object.assign(new Error('x'), { status: 400 })
      )

      const e = await uc
        .execute(
          comando({
            conferma: {
              userId: 'u1',
              doppioneConfermato: { nonVerificate: [SITO], principale: SITO },
            },
          })
        )
        .catch(x => x)

      expect(e.metadata.conferma).toEqual({
        nonVerificate: [SITO],
        principale: SITO,
        invioInSospeso: '',
      })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })
  })
})
