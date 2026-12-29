import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { AggiornaCopieCartaceeRentriUseCase } from './aggiorna-copie-cartacee-rentri.use-case'
import { ConfermaCopiaCartaceaUseCase } from './conferma-copia-cartacea.use-case'
import { ScaricaCopiaCartaceaUseCase } from './scarica-copia-cartacea.use-case'
import { CopieCartaceeRentriInMemoria } from './copie-cartacee-rentri.in-memoria'

/** Unitari di aggiornamento, conferma/respingimento e download delle copie cartacee (FIR in viaggio P11). */
describe('copie cartacee ricevute', () => {
  const TENANT = 'tenant-1'
  const ALTRO = 'tenant-2'
  const PIVA = '01234567897'
  const PIVA_ALTRO = '12345678903'
  const SITO = 'OP1234ABC000002-AB0002'
  const NUMERO = 'BCDFG000001BC'
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione')])

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function fir(): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(NUMERO)
    return f
  }

  const voce = (extra: Record<string, unknown> = {}) => ({
    identificativo: 'cart-1',
    numero_fir: NUMERO,
    data_emissione: '2026-11-20T00:00:00Z',
    data_caricamento: '2026-11-21T08:00:00Z',
    produttore: { codice_fiscale: PIVA, denominazione: 'Noi SRL', data_conferma: null },
    trasportatori: [{ codice_fiscale: PIVA_ALTRO, denominazione: 'Altro SRL' }],
    ...extra,
  })

  function costruisci(
    opzioni: {
      elenco?: any[] | Error
      fir?: FIR | null
      cfTenant?: string | null
      /** FIR che ha consumato il numero vidimato (cartaceo di continuita'). */
      vidimato?: string
    } = {}
  ) {
    const cartacee = new CopieCartaceeRentriInMemoria()
    const f = opzioni.fir === undefined ? fir() : opzioni.fir
    const firRepo = {
      findByRentriNumeroFir: jest.fn().mockResolvedValue(f),
      findById: jest.fn().mockResolvedValue(f),
    }
    const elenco = opzioni.elenco ?? []
    const client = {
      elencaCopieCartaceePerSoggetto: jest.fn(),
      confermaCopiaCartacea: jest.fn().mockResolvedValue(undefined),
      documentoCopiaCartaceaPerSoggetto: jest.fn(),
      documentoCopiaCartaceaCaricata: jest.fn(),
    }
    if (elenco instanceof Error) client.elencaCopieCartaceePerSoggetto.mockRejectedValue(elenco)
    else
      client.elencaCopieCartaceePerSoggetto.mockResolvedValue({
        risultati: elenco,
        paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: elenco.length },
      })
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(opzioni.vidimato ? [{ firId: opzioni.vidimato }] : []),
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          codiceFiscale: opzioni.cfTenant === undefined ? null : opzioni.cfTenant,
          partitaIva: PIVA,
        }),
      },
    }
    const unita = { getPrincipale: jest.fn().mockResolvedValue({ numIscrSito: SITO }) }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
    const aggiorna = new AggiornaCopieCartaceeRentriUseCase(
      firRepo as any,
      client as any,
      cartacee,
      prisma as any,
      logger
    )
    const conferma = new ConfermaCopiaCartaceaUseCase(
      firRepo as any,
      client as any,
      cartacee,
      unita as any,
      moduli as any,
      prisma as any,
      logger
    )
    const scarica = new ScaricaCopiaCartaceaUseCase(
      client as any,
      cartacee,
      moduli as any,
      prisma as any,
      unita as any
    )
    return { aggiorna, conferma, scarica, client, cartacee, firRepo }
  }

  describe('aggiornamento', () => {
    it('FIR di continuita: la copia ricevuta si aggancia dal numero vidimato consumato', async () => {
      const f = fir()
      ;(f as any)._rentriNumeroFir = undefined
      const { aggiorna, cartacee, firRepo } = costruisci({
        elenco: [voce()],
        fir: f,
        vidimato: f.id,
      })
      firRepo.findByRentriNumeroFir.mockResolvedValue(null)
      jest.spyOn(f, 'rentriNumeroFir', 'get').mockReturnValue(undefined as any)
      await aggiorna.execute(TENANT)
      expect(cartacee.righe[0].firId).toBe(f.id)
    })

    it('una copia gia ricollegata non si scollega se il FIR non si trova piu dal numero', async () => {
      const { aggiorna, cartacee, firRepo } = costruisci({ elenco: [voce()] })
      await aggiorna.execute(TENANT)
      const firId = cartacee.righe[0].firId
      expect(firId).not.toBeNull()
      firRepo.findByRentriNumeroFir.mockResolvedValue(null)
      await aggiorna.execute(TENANT)
      expect(cartacee.righe[0].firId).toBe(firId)
    })

    it('il numero FIR restituito con separatori si aggancia al FIR locale e si registra normalizzato', async () => {
      const { aggiorna, firRepo, cartacee } = costruisci({
        elenco: [voce({ numero_fir: 'BCDFG-000001 BC' })],
      })
      await aggiorna.execute(TENANT)
      expect(firRepo.findByRentriNumeroFir).toHaveBeenCalledWith(TENANT, NUMERO)
      expect(cartacee.righe[0].numeroFir).toBe(NUMERO)
    })

    it('le righe locali si leggono una volta per giro: le query non dipendono dal numero di voci', async () => {
      const voci = (n: number) =>
        Array.from({ length: n }, (_, i) =>
          voce({
            identificativo: `cart-${i}`,
            numero_fir: NUMERO,
            trasportatori: [{ codice_fiscale: PIVA, denominazione: 'Noi SRL' }],
          })
        )
      const conta = async (n: number): Promise<number> => {
        const { aggiorna, cartacee, firRepo } = costruisci({ elenco: voci(n) })
        const elenca = jest.spyOn(cartacee, 'elenca')
        await aggiorna.execute(TENANT)
        expect(firRepo.findByRentriNumeroFir).toHaveBeenCalledTimes(1) // stesso FIR: una lettura
        return elenca.mock.calls.length
      }
      expect(await conta(1)).toBe(await conta(8))
    })

    it('registra la copia da confermare, interrogando l ente col solo codice fiscale', async () => {
      const { aggiorna, client, cartacee } = costruisci({ elenco: [voce()] })
      const esito = await aggiorna.execute(TENANT)
      expect(client.elencaCopieCartaceePerSoggetto).toHaveBeenCalledWith(
        PIVA,
        { paging: { page: 1, pageSize: 100 } },
        TENANT
      )
      expect(esito.lette).toBe(1)
      expect(esito.daConfermare).toHaveLength(1)
      expect(cartacee.righe[0]).toMatchObject({
        verso: 'RICEVUTA',
        ruolo: 'PRODUTTORE',
        stato: 'DA_CONFERMARE',
        identificativoEnte: 'cart-1',
        numeroFir: NUMERO,
        produttoreDenominazione: 'Noi SRL',
      })
      expect(cartacee.righe[0].firId).not.toBeNull()
    })

    it('una copia di un FIR che non e in WasteFlow si registra con firId nullo', async () => {
      const { aggiorna, cartacee } = costruisci({ elenco: [voce()], fir: null })
      await aggiorna.execute(TENANT)
      expect(cartacee.righe).toHaveLength(1)
      expect(cartacee.righe[0].firId).toBeNull()
    })

    it('una riga per ogni ruolo in cui l azienda compare', async () => {
      const { aggiorna, cartacee } = costruisci({
        elenco: [voce({ trasportatori: [{ codice_fiscale: PIVA, denominazione: 'Noi SRL' }] })],
      })
      await aggiorna.execute(TENANT)
      expect(cartacee.righe.map(r => r.ruolo).sort()).toEqual(['PRODUTTORE', 'TRASPORTATORE'])
    })

    it('una copia in cui l azienda non compare non si registra', async () => {
      const { aggiorna, cartacee } = costruisci({
        elenco: [
          voce({
            produttore: { codice_fiscale: PIVA_ALTRO, denominazione: 'Altro' },
            trasportatori: [],
          }),
        ],
      })
      await aggiorna.execute(TENANT)
      expect(cartacee.righe).toHaveLength(0)
    })

    it('mostra come confermata solo la presa visione che l ente riporta', async () => {
      const { aggiorna, cartacee } = costruisci({
        elenco: [
          voce({
            produttore: {
              codice_fiscale: PIVA,
              denominazione: 'Noi SRL',
              data_conferma: '2026-11-22T10:00:00Z',
            },
          }),
        ],
      })
      await aggiorna.execute(TENANT)
      expect(cartacee.righe[0]).toMatchObject({ stato: 'CONFERMATA' })
      expect(cartacee.righe[0].confermataIl).toEqual(new Date('2026-11-22T10:00:00Z'))
    })

    it('non riporta a «da confermare» una copia che abbiamo respinto', async () => {
      const { aggiorna, cartacee } = costruisci({ elenco: [voce()] })
      await aggiorna.execute(TENANT)
      cartacee.righe[0].stato = 'RESPINTA'
      await aggiorna.execute(TENANT)
      expect(cartacee.righe[0].stato).toBe('RESPINTA')
      expect(cartacee.righe[0].confermataIl).toBeNull()
    })

    it('le copie caricate da noi non si rileggono come ricevute', async () => {
      const { aggiorna, cartacee } = costruisci({
        elenco: [voce({ trasportatori: [{ codice_fiscale: PIVA, denominazione: 'Noi' }] })],
      })
      await cartacee.registra(TENANT, {
        numeroFir: NUMERO,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: 'cart-1',
      })
      await aggiorna.execute(TENANT)
      expect(cartacee.righe).toHaveLength(1)
    })

    it('isola le aziende: un altro tenant non vede le righe', async () => {
      const { aggiorna, cartacee } = costruisci({ elenco: [voce()] })
      await aggiorna.execute(TENANT)
      expect(await cartacee.elenca(ALTRO)).toHaveLength(0)
    })

    it('assorbe solo 400/403/404', async () => {
      const { aggiorna } = costruisci({ elenco: Object.assign(new Error('x'), { status: 403 }) })
      await expect(aggiorna.execute(TENANT)).resolves.toMatchObject({ lette: 0 })
    })

    it.each([423, 429, 502])('con %s l errore risale (l ente e in difficolta)', async status => {
      const { aggiorna } = costruisci({ elenco: Object.assign(new Error('x'), { status }) })
      await expect(aggiorna.execute(TENANT)).rejects.toMatchObject({ status })
    })

    it('un timeout risale', async () => {
      const { aggiorna } = costruisci({
        elenco: Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }),
      })
      await expect(aggiorna.execute(TENANT)).rejects.toMatchObject({ code: 'ECONNABORTED' })
    })

    it('nessun codice fiscale nei log di avviso', async () => {
      logger.warn.mockClear()
      const { aggiorna } = costruisci({ elenco: [voce()] })
      await aggiorna.execute(TENANT)
      const testo = JSON.stringify(logger.warn.mock.calls)
      expect(testo).not.toContain(PIVA)
      expect(testo).not.toContain(PIVA_ALTRO)
    })
  })

  describe('conferma e respingimento', () => {
    async function conCopia() {
      const c = costruisci({ elenco: [voce()] })
      await c.aggiorna.execute(TENANT)
      return { ...c, id: c.cartacee.righe[0].id }
    }

    it('conferma: PUT col ruolo e l unita locale, poi CONFERMATA', async () => {
      const { conferma, client, id } = await conCopia()
      const esito = await conferma.execute({ tenantId: TENANT, copiaId: id })
      expect(client.confermaCopiaCartacea).toHaveBeenCalledWith(
        PIVA,
        { identificativo: 'cart-1', num_iscr_sito: SITO, ruolo: 'Produttore' },
        TENANT
      )
      expect(esito.giaDecisa).toBe(false)
      expect(esito.copia).toMatchObject({ stato: 'CONFERMATA' })
      expect(esito.copia.confermataIl).toBeInstanceOf(Date)
    })

    it('conferma di una copia gia confermata: nessuna chiamata', async () => {
      const { conferma, client, id } = await conCopia()
      await conferma.execute({ tenantId: TENANT, copiaId: id })
      client.confermaCopiaCartacea.mockClear()
      const esito = await conferma.execute({ tenantId: TENANT, copiaId: id })
      expect(esito.giaDecisa).toBe(true)
      expect(client.confermaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('respingere una copia non confermata: 409 locale, nessuna chiamata all ente', async () => {
      const { conferma, client, cartacee, id } = await conCopia()
      await expect(
        conferma.execute({ tenantId: TENANT, copiaId: id, respingi: true })
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_CARTACEA_NON_CONFERMATA' } })
      expect(client.confermaCopiaCartacea).not.toHaveBeenCalled()
      expect(cartacee.righe[0].stato).toBe('DA_CONFERMARE')
    })

    it('annulla la conferma: PUT con respingi true, poi RESPINTA senza data di conferma', async () => {
      const { conferma, client, id } = await conCopia()
      await conferma.execute({ tenantId: TENANT, copiaId: id })
      client.confermaCopiaCartacea.mockClear()
      const esito = await conferma.execute({ tenantId: TENANT, copiaId: id, respingi: true })
      expect(client.confermaCopiaCartacea).toHaveBeenCalledWith(
        PIVA,
        expect.objectContaining({ identificativo: 'cart-1', respingi: true }),
        TENANT
      )
      expect(esito.copia).toMatchObject({ stato: 'RESPINTA', confermataIl: null })
    })

    it('dopo una conferma si puo respingere (annulla la presa visione)', async () => {
      const { conferma, id } = await conCopia()
      await conferma.execute({ tenantId: TENANT, copiaId: id })
      const esito = await conferma.execute({ tenantId: TENANT, copiaId: id, respingi: true })
      expect(esito.copia).toMatchObject({ stato: 'RESPINTA', confermataIl: null })
    })

    it('non si conferma la copia di un altro tenant (come se non esistesse)', async () => {
      const { conferma, client, id } = await conCopia()
      await expect(conferma.execute({ tenantId: ALTRO, copiaId: id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
      expect(client.confermaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('una copia caricata da noi non si conferma', async () => {
      const { conferma, cartacee } = await conCopia()
      const mia = await cartacee.registra(TENANT, {
        numeroFir: NUMERO,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: 'mia-1',
      })
      await expect(conferma.execute({ tenantId: TENANT, copiaId: mia.id })).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_RICEVUTA' },
      })
    })

    it('copia di un FIR non in WasteFlow: si conferma lo stesso', async () => {
      const c = costruisci({ elenco: [voce()], fir: null })
      await c.aggiorna.execute(TENANT)
      const esito = await c.conferma.execute({ tenantId: TENANT, copiaId: c.cartacee.righe[0].id })
      expect(esito.copia).toMatchObject({ stato: 'CONFERMATA', firId: null })
    })

    it('FIR locale bloccato all invio: nessuna chiamata', async () => {
      const { conferma, client, id, firRepo } = await conCopia()
      const bloccato = fir()
      jest.spyOn(bloccato, 'bloccatoInvio', 'get').mockReturnValue(true)
      firRepo.findById.mockResolvedValue(bloccato)
      await expect(conferma.execute({ tenantId: TENANT, copiaId: id })).rejects.toBeDefined()
      expect(client.confermaCopiaCartacea).not.toHaveBeenCalled()
    })

    it('403/404 dell ente: non consentita, la riga non cambia', async () => {
      const { conferma, client, cartacee, id } = await conCopia()
      client.confermaCopiaCartacea.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }))
      await expect(conferma.execute({ tenantId: TENANT, copiaId: id })).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_CONSENTITA' },
      })
      expect(cartacee.righe[0].stato).toBe('DA_CONFERMARE')
    })

    it('400 dell ente: 409 col motivo', async () => {
      const { conferma, client, id } = await conCopia()
      await conferma.execute({ tenantId: TENANT, copiaId: id })
      client.confermaCopiaCartacea.mockRejectedValue(
        Object.assign(new Error('x'), {
          status: 400,
          problemDetail: 'Nessuna conferma da annullare',
        })
      )
      const e = await conferma
        .execute({ tenantId: TENANT, copiaId: id, respingi: true })
        .catch(x => x)
      expect(e.metadata.rule).toBe('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
      expect(e.metadata.details).toContain('Nessuna conferma da annullare')
    })

    it('5xx dell ente risale (diventa 503 nel controller) e la riga non cambia', async () => {
      const { conferma, client, cartacee, id } = await conCopia()
      client.confermaCopiaCartacea.mockRejectedValue(Object.assign(new Error('x'), { status: 502 }))
      await expect(conferma.execute({ tenantId: TENANT, copiaId: id })).rejects.toMatchObject({
        status: 502,
      })
      expect(cartacee.righe[0].stato).toBe('DA_CONFERMARE')
    })
  })

  describe('nome del file', () => {
    it('niente percorso, controlli o estensione diversa dal tipo riconosciuto', () => {
      const { nomeFileSicuro } = jest.requireActual('./copia-cartacea-condizioni')
      expect(nomeFileSicuro('../../etc/passwd.exe', 'application/pdf')).toBe('passwd.pdf')
      expect(nomeFileSicuro('a\u0000b\n.png', 'image/jpeg')).toBe('ab.jpg')
      expect(nomeFileSicuro('', 'image/png')).toBe('copia-cartacea.png')
    })
  })

  describe('documento', () => {
    async function conCopia() {
      const c = costruisci({ elenco: [voce()] })
      await c.aggiorna.execute(TENANT)
      return { ...c, id: c.cartacee.righe[0].id }
    }

    it('scarica dall ente il file ricevuto, col tipo riconosciuto dal contenuto', async () => {
      const { scarica, client, id } = await conCopia()
      client.documentoCopiaCartaceaPerSoggetto.mockResolvedValue({
        nome_file: 'fir.pdf',
        mime: 'text/html',
        content: PDF.toString('base64'),
      })
      const doc = await scarica.execute(TENANT, id)
      expect(client.documentoCopiaCartaceaPerSoggetto).toHaveBeenCalledWith(PIVA, 'cart-1', TENANT)
      expect(doc).toMatchObject({ nomeFile: 'fir.pdf', mime: 'application/pdf' })
      expect(doc.contenuto.equals(PDF)).toBe(true)
    })

    it('la copia caricata da noi si chiede col percorso del trasportatore', async () => {
      const { scarica, client, cartacee } = await conCopia()
      const mia = await cartacee.registra(TENANT, {
        numeroFir: NUMERO,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
        stato: 'CARICATA',
        identificativoEnte: 'mia-1',
        numIscrSito: SITO,
        nomeFile: 'mia.pdf',
      })
      client.documentoCopiaCartaceaCaricata.mockResolvedValue({
        content: PDF.toString('base64'),
      })
      const doc = await scarica.execute(TENANT, mia.id)
      expect(client.documentoCopiaCartaceaCaricata).toHaveBeenCalledWith(SITO, 'mia-1', TENANT)
      expect(doc.nomeFile).toBe('mia.pdf')
    })

    it('un contenuto che non e PDF/JPG/PNG non si consegna', async () => {
      const { scarica, client, id } = await conCopia()
      client.documentoCopiaCartaceaPerSoggetto.mockResolvedValue({
        nome_file: 'x.pdf',
        mime: 'application/pdf',
        content: Buffer.from('<html><script>1</script>').toString('base64'),
      })
      await expect(scarica.execute(TENANT, id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_DOCUMENTO_NON_VALIDO' },
      })
    })

    it('documento assente o 404 dell ente: non disponibile', async () => {
      const { scarica, client, id } = await conCopia()
      client.documentoCopiaCartaceaPerSoggetto.mockResolvedValue(null)
      await expect(scarica.execute(TENANT, id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_DISPONIBILE' },
      })
      client.documentoCopiaCartaceaPerSoggetto.mockRejectedValue(
        Object.assign(new Error('x'), { status: 404 })
      )
      await expect(scarica.execute(TENANT, id)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_DISPONIBILE' },
      })
    })

    it('copia presso l ente da riconoscere: si scarica con la propria unita locale', async () => {
      const { scarica, client } = await conCopia()
      client.documentoCopiaCartaceaCaricata.mockResolvedValue({
        nome_file: 'fuori.pdf',
        content: Buffer.from('%PDF-1.4 x').toString('base64'),
      })
      const doc = await scarica.daRiconoscere(TENANT, 'fuori-1')
      expect(client.documentoCopiaCartaceaCaricata).toHaveBeenCalledWith(SITO, 'fuori-1', TENANT)
      expect(doc).toMatchObject({ nomeFile: 'fuori.pdf', mime: 'application/pdf' })
      client.documentoCopiaCartaceaCaricata.mockRejectedValue(
        Object.assign(new Error('x'), { status: 404 })
      )
      await expect(scarica.daRiconoscere(TENANT, 'fuori-1')).rejects.toMatchObject({
        metadata: { rule: 'COPIA_CARTACEA_NON_DISPONIBILE' },
      })
    })

    it('la copia di un altro tenant non si scarica', async () => {
      const { scarica, client, id } = await conCopia()
      await expect(scarica.execute(ALTRO, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
      expect(client.documentoCopiaCartaceaPerSoggetto).not.toHaveBeenCalled()
    })
  })
})
