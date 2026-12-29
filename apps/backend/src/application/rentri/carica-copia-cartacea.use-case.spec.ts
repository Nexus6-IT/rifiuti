import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { CaricaCopiaCartaceaUseCase } from './carica-copia-cartacea.use-case'
import { CopieCartaceeRentriInMemoria } from './copie-cartacee-rentri.in-memoria'
import { eInvioInSospeso } from './copie-cartacee-rentri.port'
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

  it('la stessa scansione per lo stesso FIR non si ricarica', async () => {
    const { uc, client } = costruisci(fir())
    await uc.execute(comando())
    const seconda = await uc.execute(comando())
    expect(seconda.giaPresente).toBe(true)
    expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
  })

  it('un altra scansione dello stesso FIR si carica', async () => {
    const { uc, client } = costruisci(fir())
    await uc.execute(comando())
    await uc.execute(
      comando({ file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' } })
    )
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
      // Quando l'ente la mostra, si registra al posto della provvisoria (nessun duplicato, nessun POST).
      client.elencaCopieCartaceeCaricate.mockResolvedValue({
        risultati: [
          { identificativo: 'vero-1', numero_fir: NUMERO, data_emissione: '2026-11-20T00:00:00Z' },
        ],
        paging: {},
      })
      const esito = await uc.execute(comando())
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
      const nuovoInvio = { conferma: { userId: 'u1', nuovoInvio: true } }

      /** Un primo invio dall'esito incerto, partito `minuti` fa. */
      async function dopoUnEsitoIncerto(minuti = 11) {
        const s = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await s.uc.execute(comando()).catch(() => undefined)
        const [riga] = s.cartacee.righe
        riga.caricataIl = riga.rilevataIl = new Date(Date.now() - minuti * 60_000)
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
        expect((await uc.execute(comando())).copia.identificativoEnte).toBe('nuova')
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      }
    )

    it('dopo il POST compaiono due copie: quale sia la nostra non e certo, provenienza ELENCO_ENTE', async () => {
      const { uc, client } = costruisci(fir(), { esito: { errore: false, esito: {} } })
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
      expect((await uc.execute(comando())).copia.provenienza).toBe('ELENCO_ENTE')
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
        comando({ file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' } })
      )
      expect(esito.copia.identificativoEnte).toBe('nuova')
    })

    describe('invio in sospeso e copia presso l ente con data precedente', () => {
      async function dopoUndiciMinuti(dataCaricamento: (inviata: Date) => string) {
        const s = costruisci(fir(), {
          avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
        })
        await uc502(s.uc)
        const riga = s.cartacee.righe[0]
        const inviata = new Date(Date.now() - 11 * 60_000)
        riga.caricataIl = inviata
        riga.rilevataIl = inviata
        s.client.elencaCopieCartaceeCaricate.mockResolvedValue({
          risultati: [
            {
              identificativo: 'forse-nostra',
              numero_fir: NUMERO,
              data_emissione: '2026-11-20T00:00:00Z',
              data_caricamento: dataCaricamento(inviata),
            },
          ],
          paging: {},
        })
        return s
      }
      const uc502 = (uc: CaricaCopiaCartaceaUseCase) =>
        expect(uc.execute(comando())).rejects.toMatchObject({ status: 502 })

      it('ente a -2 minuti: ci si ferma e si chiede, nessun secondo POST', async () => {
        const { uc, client } = await dopoUndiciMinuti(d =>
          new Date(d.getTime() - 120_000).toISOString()
        )
        await expect(uc.execute(comando())).rejects.toMatchObject({
          metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' },
        })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('anche per un ALTRO file: nessun secondo POST', async () => {
        const { uc, client } = await dopoUndiciMinuti(d =>
          new Date(d.getTime() - 120_000).toISOString()
        )
        await expect(
          uc.execute(
            comando({ file: { nomeFile: 'b.jpg', contenuto: JPG, mimeDichiarato: 'image/jpeg' } })
          )
        ).rejects.toMatchObject({ metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' } })
        expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
      })

      it('data senza offset: si legge come ora di Roma e la copia si riconosce', async () => {
        const { uc, client } = await dopoUndiciMinuti(senzaOffset)
        expect(await uc.execute(comando())).toMatchObject({
          giaPresente: true,
          copia: { identificativoEnte: 'forse-nostra' },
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
      const esito = await uc.execute(comando())
      expect(esito.copia.identificativoEnte).toBe('nuova')
      expect(client.elencaCopieCartaceeCaricate).toHaveBeenCalledWith(
        SITO,
        { numeroFir: NUMERO },
        TENANT
      )
    })

    it('esito incerto precedente: l ente ha gia la copia (stesso FIR e data), la registra senza un secondo POST', async () => {
      const { uc, client, cartacee } = costruisci(fir(), {
        elenco: [
          { identificativo: 'gia-1', numero_fir: NUMERO, data_emissione: '2026-11-20T00:00:00Z' },
        ],
      })
      const esito = await uc.execute(comando())
      expect(esito.giaPresente).toBe(true)
      expect(esito.copia.identificativoEnte).toBe('gia-1')
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
      expect(cartacee.righe).toHaveLength(1)
    })

    it('seconda scansione dall esito incerto con un altra copia gia registrata: nessun secondo POST', async () => {
      const { uc, client, cartacee } = costruisci(fir(), {
        avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
      })
      // Una copia vera, registrata prima (contenuto diverso).
      await cartacee.registra(TENANT, {
        firId: null,
        numeroFir: NUMERO,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: 'vera-0',
        numIscrSito: SITO,
        nomeFile: 'altra.pdf',
        mime: 'application/pdf',
        dimensioneByte: 3,
        sha256: 'b'.repeat(64),
        dataEmissione: new Date('2026-11-20T00:00:00Z'),
        caricataIl: new Date(),
      } as any)
      await expect(uc.execute(comando())).rejects.toMatchObject({ status: 502 })
      client.elencaCopieCartaceeCaricate.mockResolvedValue({
        risultati: [
          { identificativo: 'vera-0', numero_fir: NUMERO, data_emissione: '2026-11-20T00:00:00Z' },
          { identificativo: 'vero-1', numero_fir: NUMERO, data_emissione: '2026-11-20T00:00:00Z' },
        ],
        paging: {},
      })
      const esito = await uc.execute(comando())
      // Adotta quella dell'ente non ancora registrata, scartando la nostra gia' registrata.
      expect(esito).toMatchObject({ giaPresente: true, copia: { identificativoEnte: 'vero-1' } })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('l ente restituisce il numero FIR con separatori: la copia si aggancia comunque', async () => {
      const { uc, client } = costruisci(fir(), {
        elenco: [
          {
            identificativo: 'con-sep',
            numero_fir: 'BCDFG 000001-BC',
            data_emissione: '2026-11-20T00:00:00Z',
          },
        ],
      })
      const esito = await uc.execute(comando())
      expect(esito).toMatchObject({ giaPresente: true, copia: { identificativoEnte: 'con-sep' } })
      expect(client.caricaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('con un tentativo incerto non adotta una copia caricata prima di lui (dal portale)', async () => {
      const { uc, client } = costruisci(fir(), {
        avvio: Object.assign(new Error('Bad Gateway'), { status: 502 }),
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({ status: 502 })
      client.elencaCopieCartaceeCaricate.mockResolvedValue({
        risultati: [
          {
            identificativo: 'del-portale',
            numero_fir: NUMERO,
            data_emissione: '2026-11-20T00:00:00Z',
            data_caricamento: '2020-01-01T00:00:00Z',
          },
        ],
        paging: {},
      })
      await expect(uc.execute(comando())).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DA_VERIFICARE' },
      })
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
    })

    it('copia trovata dall ente con un altro produttore: non adottata', async () => {
      const { uc, client } = costruisci(fir(), {
        elenco: [
          {
            identificativo: 'altrui',
            numero_fir: NUMERO,
            data_emissione: '2026-11-20T00:00:00Z',
            produttore: { codice_fiscale: '99999999999' },
          },
        ],
      })
      const esito = await uc.execute(comando())
      expect(esito.giaPresente).toBe(false)
      expect(client.caricaCopiaCartacea).toHaveBeenCalledTimes(1)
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
})
