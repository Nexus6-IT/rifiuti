import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { CaricaQuartaCopiaUseCase } from './carica-quarta-copia.use-case'
import { CopieRentriInMemoria } from './copie-rentri.in-memoria'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'
import {
  EsitoIncertoEnteError,
  segnaRichiestaNonPartita,
} from '../../infrastructure/rentri/esito-incerto.error'

/** Unitario di `CaricaQuartaCopiaUseCase` (FIR in viaggio P10): ente e archivi simulati, nessuna rete. */
describe('CaricaQuartaCopiaUseCase', () => {
  const TENANT = 'tenant-1'
  const CF_DEST = '01234567890'
  const SITO = 'OP1234ABC000002-AB0002'
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xfir')])

  function fir(stato: any = 'Accettato', destinatarioCf: string | undefined = CF_DEST): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
      destinatario: destinatarioCf
        ? { ragioneSociale: 'Dest SRL', partitaIva: destinatarioCf }
        : undefined,
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced('BCDFG000001BC')
    if (stato) f.applyRentriStato(stato)
    return f
  }

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function costruisci(
    f: FIR | null,
    opzioni: {
      moduli?: string[]
      sede?: { numIscrSito: string } | null
      avvio?: any
      esito?: any
      elenco?: any[]
      identificativiTenant?: { codiceFiscale: string | null; partitaIva: string }
    } = {}
  ) {
    const firRepo = { findById: jest.fn().mockResolvedValue(f) }
    const client = {
      caricaCopiaDigitale: jest.fn(),
      attendiEsitoCaricamento: jest.fn(),
      elencaCopieDigitaliCaricate: jest
        .fn()
        .mockResolvedValue({ risultati: opzioni.elenco ?? [], paging: {} }),
    }
    if (opzioni.avvio instanceof Error) client.caricaCopiaDigitale.mockRejectedValue(opzioni.avvio)
    else client.caricaCopiaDigitale.mockResolvedValue(opzioni.avvio ?? { transazioneId: 'tx-1' })
    if (opzioni.esito instanceof Error)
      client.attendiEsitoCaricamento.mockRejectedValue(opzioni.esito)
    else
      client.attendiEsitoCaricamento.mockResolvedValue(
        opzioni.esito ?? { errore: false, esito: { identificativo: 'copia-1' } }
      )
    const xfir = new XfirRentriInMemoria()
    const scarica = {
      execute: jest.fn().mockImplementation(async () => {
        await xfir.salva(TENANT, f!.id, {
          numeroFir: 'BCDFG000001BC',
          contenuto: ZIP,
          sha256: 'a'.repeat(64),
          nomeFile: 'x.zip',
          statoFormulario: f!.rentriStatoFormulario ?? null,
          origine: 'MANUALE',
        })
      }),
    }
    const copie = new CopieRentriInMemoria()
    const unita = {
      getPrincipale: jest
        .fn()
        .mockResolvedValue(opzioni.sede === undefined ? { numIscrSito: SITO } : opzioni.sede),
      listForTenant: jest.fn().mockResolvedValue([{ numIscrSito: SITO }]),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(opzioni.moduli ?? ['rentri']) }
    const registro: any[] = []
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
      tenant: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            opzioni.identificativiTenant ?? { codiceFiscale: null, partitaIva: CF_DEST }
          ),
      },
      firCopiaRentri: {
        findFirst: jest
          .fn()
          .mockImplementation(
            async () =>
              (await copie.elenca(TENANT, f!.id)).find(c => c.ruolo === 'DESTINATARIO') ?? null
          ),
      },
      activityLog: {
        create: jest.fn().mockImplementation(async ({ data }) => {
          const riga = { id: `log-${registro.length + 1}`, createdAt: new Date(), ...data }
          registro.push(riga)
          return riga
        }),
        findMany: jest
          .fn()
          .mockImplementation(async ({ where }) =>
            registro
              .filter(r => r.firId === where.firId && where.action.in.includes(r.action))
              .reverse()
          ),
      },
    }
    const successivi = new DestinatariSuccessiviInMemoria()
    const uc = new CaricaQuartaCopiaUseCase(
      firRepo as any,
      client as any,
      scarica as any,
      xfir,
      copie,
      unita as any,
      moduli as any,
      new RisolviDestinatarioCorrente(
        prisma as any,
        { leggiFormulario: jest.fn().mockRejectedValue(new Error('ente non letto')) },
        { listForTenant: jest.fn().mockResolvedValue([]) },
        successivi,
        { warn: jest.fn() }
      ),
      logger,
      prisma as any,
      { intervalloMs: 1, maxTentativi: 2 }
    )
    const audit: jest.Mock = prisma.activityLog.create
    const azioni = () => registro.map(r => r.action)
    return { uc, client, xfir, scarica, copie, successivi, unita, audit, registro, azioni }
  }

  const cmd = (f: FIR) => ({ firId: f.id, tenantId: TENANT })

  const AVVIATO = 'RENTRI_COPIA_DIGITALE_INVIO_AVVIATO'
  const CHIUSO = 'RENTRI_COPIA_DIGITALE_INVIO_CHIUSO'

  /** Un invio di `minuti` fa rimasto senza chiusura. */
  const tentativoAperto = (registro: any[], f: FIR, minuti = 11) =>
    registro.push({
      id: 'tentativo-1',
      tenantId: TENANT,
      firId: f.id,
      action: AVVIATO,
      createdAt: new Date(Date.now() - minuti * 60_000),
      metadata: {},
    })

  it("carica l'ultimo xFIR, attende l'esito e registra la copia DESTINATARIO", async () => {
    const f = fir()
    const { uc, client, copie, scarica } = costruisci(f)
    const esito = await uc.execute(cmd(f))
    expect(scarica.execute).toHaveBeenCalledTimes(1) // archivio vuoto: lo scarica prima
    expect(client.caricaCopiaDigitale).toHaveBeenCalledWith(
      'BCDFG000001BC',
      SITO,
      ZIP.toString('base64'),
      undefined,
      TENANT
    )
    expect(esito.giaPresente).toBe(false)
    expect(esito.copia).toMatchObject({
      ruolo: 'DESTINATARIO',
      stato: 'CARICATA',
      identificativoEnte: 'copia-1',
      numIscrSito: SITO,
      xfirSha256: 'a'.repeat(64),
    })
    expect(copie.righe).toHaveLength(1)
  })

  describe('dopo il cambio della sede principale', () => {
    const NUOVA = 'OP1234ABC000003-AB0003'
    const sulSito = (sito: string) => async (s: string) => ({
      risultati: s === sito ? [{ numero_fir: 'BCDFG000001BC', identificativo: 'copia-A' }] : [],
      paging: {},
    })
    const cambiata = (unita: { getPrincipale: jest.Mock; listForTenant: jest.Mock }) => {
      unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })
      unita.listForTenant.mockResolvedValue([{ numIscrSito: NUOVA }, { numIscrSito: SITO }])
    }

    it('una copia già presso l’ente a nome della sede di prima non si ricarica', async () => {
      const f = fir()
      const { uc, client, unita } = costruisci(f)
      cambiata(unita)
      client.elencaCopieDigitaliCaricate.mockImplementation(sulSito(SITO))

      const esito = await uc.execute(cmd(f))

      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
      expect(esito.giaPresente).toBe(true)
      expect(esito.copia).toMatchObject({ identificativoEnte: 'copia-A', numIscrSito: SITO })
    })

    const illeggibile = (client: any, status: number) =>
      client.elencaCopieDigitaliCaricate.mockImplementation(async (s: string) => {
        if (s === SITO) throw Object.assign(new Error('x'), { status })
        return { risultati: [], paging: {} }
      })

    it.each([400, 403, 404])(
      'elenco della sede di prima rifiutato (%s): senza conferma non parte nulla',
      async status => {
        const f = fir()
        const { uc, client, unita, copie } = costruisci(f)
        cambiata(unita)
        illeggibile(client, status)

        const e = await uc.execute(cmd(f)).catch(x => x)

        expect(e.metadata.rule).toBe('COPIA_SEDE_DA_CONFERMARE')
        expect(e.metadata.details).toContain(SITO)
        expect(e.metadata.details).toContain(NUOVA)
        expect(e.metadata.details).toContain('due volte')
        expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
        expect(copie.righe).toHaveLength(0)
      }
    )

    const chiesta = () => ({ nonVerificate: [SITO], principale: NUOVA })

    describe('dopo un tentativo senza esito certo', () => {
      it('la principale si rilegge prima del POST: se la copia c’è, si adotta e non si invia', async () => {
        const f = fir()
        const { uc, client, unita, registro } = costruisci(f)
        cambiata(unita)
        tentativoAperto(registro, f)
        client.elencaCopieDigitaliCaricate.mockImplementation(sulSito(NUOVA))

        const esito = await uc.execute(cmd(f))

        expect(esito).toMatchObject({ giaPresente: true, copia: { numIscrSito: NUOVA } })
        expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
      })

      it.each([
        [403, 'COPIA_SEDE_DA_CONFERMARE'],
        [503, 'COPIA_ELENCO_NON_LEGGIBILE'],
      ])('elenco della principale non leggibile (%s): %s, non parte', async (status, rule) => {
        const f = fir()
        const { uc, client, registro } = costruisci(f)
        tentativoAperto(registro, f)
        client.elencaCopieDigitaliCaricate.mockRejectedValue(
          Object.assign(new Error('x'), { status })
        )

        await expect(uc.execute(cmd(f))).rejects.toMatchObject({ metadata: { rule } })
        expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
      })

      it('senza tentativi incerti la principale non si legge prima del POST', async () => {
        const f = fir()
        const { uc, client } = costruisci(f)

        await uc.execute(cmd(f))

        expect(client.elencaCopieDigitaliCaricate).not.toHaveBeenCalled()
      })
    })

    it.each([
      ['POST senza risposta certa', { avvio: new EsitoIncertoEnteError(503) }],
      ['elaborazione non conclusa', { esito: new PollingNonConclusoError('(2) in attesa') }],
      [
        'stato dell’elaborazione non letto',
        { esito: Object.assign(new Error('x'), { status: 503 }) },
      ],
    ])('%s: il tentativo resta aperto', async (_, opzioni) => {
      const f = fir()
      const { uc, azioni } = costruisci(f, opzioni)

      await expect(uc.execute(cmd(f))).rejects.toBeDefined()

      expect(azioni()).toEqual([AVVIATO])
    })

    it('la domanda porta le unità non controllate e la principale', async () => {
      const f = fir()
      const { uc, client, unita } = costruisci(f)
      cambiata(unita)
      illeggibile(client, 403)

      await expect(uc.execute(cmd(f))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_SEDE_DA_CONFERMARE', conferma: chiesta() },
      })
    })

    it.each([
      ['il vecchio booleano', { confermaSedeNonVerificata: true }],
      ['un’altra principale', { confermaSede: { nonVerificate: [SITO], principale: SITO } }],
      ['altre unità', { confermaSede: { nonVerificate: [NUOVA], principale: NUOVA } }],
    ])('conferma che non vale (%s): si chiede di nuovo e non parte', async (_, extra) => {
      const f = fir()
      const { uc, client, unita, audit } = costruisci(f)
      cambiata(unita)
      illeggibile(client, 403)

      await expect(uc.execute({ ...cmd(f), ...(extra as object) })).rejects.toMatchObject({
        metadata: { rule: 'COPIA_SEDE_DA_CONFERMARE', conferma: chiesta() },
      })
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
      expect(audit).not.toHaveBeenCalled()
    })

    it('con la conferma la copia parte dalla principale, con utente e audit', async () => {
      const f = fir()
      const { uc, client, unita, audit } = costruisci(f)
      cambiata(unita)
      illeggibile(client, 403)

      await uc.execute({ ...cmd(f), userId: 'u-1', confermaSede: chiesta() })

      expect(client.caricaCopiaDigitale.mock.calls[0][1]).toBe(NUOVA)
      expect(audit).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u-1',
          firId: f.id,
          action: 'RENTRI_COPIA_DIGITALE_SEDE_NON_VERIFICATA_CONFERMATA',
          metadata: { numeroFir: 'BCDFG000001BC', unitaLocaliNonVerificate: [SITO] },
        }),
      })
    })

    it('senza traccia della conferma la copia non parte', async () => {
      const f = fir()
      const { uc, client, unita, audit } = costruisci(f)
      cambiata(unita)
      illeggibile(client, 403)
      audit.mockRejectedValue(new Error('db'))

      await expect(uc.execute({ ...cmd(f), confermaSede: chiesta() })).rejects.toThrow('db')
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
    })

    it.each([401, 429, 503])(
      'elenco della sede di prima non disponibile (%s): non parte, nemmeno con la conferma',
      async status => {
        const f = fir()
        const { uc, client, unita } = costruisci(f)
        cambiata(unita)
        illeggibile(client, status)

        await expect(uc.execute({ ...cmd(f), confermaSede: chiesta() })).rejects.toMatchObject({
          metadata: { rule: 'COPIA_ELENCO_NON_LEGGIBILE' },
        })
        expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
      }
    )

    it('una sede illeggibile non fa chiedere nulla se la copia si trova su un’altra', async () => {
      const f = fir()
      const TERZA = 'OP1234ABC000004-AB0004'
      const { uc, client, unita } = costruisci(f)
      cambiata(unita)
      unita.listForTenant.mockResolvedValue([
        { numIscrSito: NUOVA },
        { numIscrSito: SITO },
        { numIscrSito: TERZA },
      ])
      client.elencaCopieDigitaliCaricate.mockImplementation(async (s: string) => {
        if (s === SITO) throw Object.assign(new Error('x'), { status: 503 })
        return sulSito(TERZA)(s)
      })

      const esito = await uc.execute(cmd(f))

      expect(esito.copia).toMatchObject({ identificativoEnte: 'copia-A', numIscrSito: TERZA })
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
    })

    it('dopo un 400 la copia si cerca su tutte le sedi', async () => {
      const f = fir()
      const { uc, client, unita } = costruisci(f, {
        avvio: new Error('sostituito sotto'),
      })
      cambiata(unita)
      // Compare solo dopo il POST: la ricerca che lo precede non la vede.
      let partito = false
      client.caricaCopiaDigitale.mockImplementation(async () => {
        partito = true
        throw Object.assign(new Error('gia caricata'), { status: 400 })
      })
      client.elencaCopieDigitaliCaricate.mockImplementation(async (s: string) =>
        partito ? sulSito(SITO)(s) : { risultati: [], paging: {} }
      )

      const esito = await uc.execute(cmd(f))

      expect(esito.copia).toMatchObject({ identificativoEnte: 'copia-A', numIscrSito: SITO })
    })
  })

  it('non riscarica un xFIR gia archiviato dello stato attuale', async () => {
    const f = fir()
    const { uc, xfir, scarica } = costruisci(f)
    await xfir.salva(TENANT, f.id, {
      numeroFir: 'BCDFG000001BC',
      contenuto: ZIP,
      sha256: 'b'.repeat(64),
      nomeFile: null,
      statoFormulario: 'Accettato',
      origine: 'AUTOMATICO',
    })
    await uc.execute(cmd(f))
    expect(scarica.execute).not.toHaveBeenCalled()
  })

  it('rinfresca l xFIR archiviato se lo stato del formulario e cambiato', async () => {
    const f = fir('RespintoAccettatoParzialmente')
    const { uc, xfir, scarica } = costruisci(f)
    await xfir.salva(TENANT, f.id, {
      numeroFir: 'BCDFG000001BC',
      contenuto: ZIP,
      sha256: 'b'.repeat(64),
      nomeFile: null,
      statoFormulario: 'InserimentoAccettazione',
      origine: 'AUTOMATICO',
    })
    await uc.execute(cmd(f))
    expect(scarica.execute).toHaveBeenCalledTimes(1)
  })

  it('FIR non in stato finale: 409 COPIA_STATO_NON_AMMESSO, nessuna chiamata', async () => {
    const f = fir('InserimentoAccettazione')
    const { uc, client } = costruisci(f)
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_STATO_NON_AMMESSO' },
    })
    expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
  })

  it('tenant non destinatario: 409 COPIA_SOLO_DESTINATARIO', async () => {
    const f = fir('Accettato', '99999999999')
    const { uc, client } = costruisci(f)
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_SOLO_DESTINATARIO' },
    })
    expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
  })

  it('riconosce il destinatario anche dal codice fiscale del tenant', async () => {
    const f = fir('Accettato', 'RSSMRA80A01F205X')
    const { uc } = costruisci(f, {
      identificativiTenant: { codiceFiscale: 'rssmra80a01f205x', partitaIva: '11111111111' },
    })
    await expect(uc.execute(cmd(f))).resolves.toBeDefined()
  })

  const successivoAggiunto = (successivi: DestinatariSuccessiviInMemoria, f: FIR, cf: string) =>
    successivi.aggiungi(TENANT, f.id, {
      destinatarioId: null,
      sedeId: null,
      denominazione: 'Nuovo',
      codiceFiscale: cf,
      numIscrSito: null,
      indirizzo: null,
      corpo: {},
      eventoInvioId: `ev-${cf}`,
    })

  it('con un destinatario successivo la copia la restituisce lui, non quello di partenza', async () => {
    const f = fir('RespintoAccettatoParzialmente')
    const originale = costruisci(f)
    await successivoAggiunto(originale.successivi, f, '99999999999')
    await expect(originale.uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_SOLO_DESTINATARIO' },
    })
    // Il tenant del destinatario successivo puo' restituirla.
    const successivo = costruisci(f, {
      identificativiTenant: { codiceFiscale: null, partitaIva: '99999999999' },
    })
    await successivoAggiunto(successivo.successivi, f, '99999999999')
    await expect(successivo.uc.execute(cmd(f))).resolves.toMatchObject({ giaPresente: false })
  })

  it('un destinatario successivo annullato non conta: torna quello di partenza', async () => {
    const f = fir('RespintoAccettatoParzialmente')
    const { uc, successivi } = costruisci(f)
    await successivoAggiunto(successivi, f, '99999999999')
    await successivi.annullaUltimo(TENANT, f.id)
    await expect(uc.execute(cmd(f))).resolves.toBeDefined()
  })

  it('esito asincrono con errore ma copia gia caricata presso l ente: la registra senza errore', async () => {
    const f = fir()
    const { uc, copie } = costruisci(f, {
      esito: { errore: true, validazione: [{ campo: 'xfir', codice_messaggio: 'GIA_CARICATA' }] },
      elenco: [{ numero_fir: 'BCDFG000001BC', identificativo: 'gia-su-ente' }],
    })
    const esito = await uc.execute(cmd(f))
    expect(esito.giaPresente).toBe(true)
    expect(copie.righe[0].identificativoEnte).toBe('gia-su-ente')
    // La copia c'era gia' presso l'ente: non si sa quale xFIR contenga, quindi niente sha dell'xFIR corrente.
    expect(copie.righe[0].xfirSha256).toBeNull()
  })

  it('senza unita locale: 409 UNITA_LOCALE_MANCANTE', async () => {
    const f = fir()
    const { uc } = costruisci(f, { sede: null })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'UNITA_LOCALE_MANCANTE' },
    })
  })

  it('modulo RENTRI non attivo, FIR di un altro tenant e FIR non legato', async () => {
    const f = fir()
    await expect(costruisci(f, { moduli: [] }).uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'MODULO_NON_ATTIVO' },
    })
    await expect(
      costruisci(f).uc.execute({ firId: f.id, tenantId: 'altro' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const nonLegato = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
    } as any)
    await expect(costruisci(nonLegato).uc.execute(cmd(nonLegato))).rejects.toMatchObject({
      metadata: { rule: 'FIR_NON_LEGATO_RENTRI' },
    })
  })

  it('copia gia registrata: nessuna chiamata all ente, giaPresente', async () => {
    const f = fir()
    const { uc, client, copie } = costruisci(f)
    await copie.registra(TENANT, {
      firId: f.id,
      numeroFir: 'BCDFG000001BC',
      ruolo: 'DESTINATARIO',
      stato: 'CARICATA',
      identificativoEnte: 'copia-vecchia',
    })
    const esito = await uc.execute(cmd(f))
    expect(esito.giaPresente).toBe(true)
    expect(esito.copia.identificativoEnte).toBe('copia-vecchia')
    expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
  })

  it('400 «gia caricata»: cerca la copia presso l ente e la registra senza errore', async () => {
    const f = fir()
    const { uc, client, copie } = costruisci(f, {
      avvio: new RentriApiError(400, 'Modello dati non valido', 'xFIR gia presente', false),
      elenco: [{ numero_fir: 'BCDFG000001BC', identificativo: 'copia-esistente' }],
    })
    const esito = await uc.execute(cmd(f))
    expect(client.elencaCopieDigitaliCaricate).toHaveBeenCalledWith(
      SITO,
      { numeroFir: 'BCDFG000001BC' },
      TENANT
    )
    expect(esito.giaPresente).toBe(true)
    expect(copie.righe[0]).toMatchObject({
      identificativoEnte: 'copia-esistente',
      stato: 'CARICATA',
    })
  })

  describe('esito incerto del POST (pila 6 A.2)', () => {
    it('trovata presso l ente: adotta la copia, un solo POST, giaPresente', async () => {
      const f = fir()
      const { uc, client, copie } = costruisci(f, {
        avvio: new EsitoIncertoEnteError(503),
        elenco: [{ numero_fir: 'BCDFG000001BC', identificativo: 'copia-trovata' }],
      })
      const esito = await uc.execute(cmd(f))
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
      expect(client.attendiEsitoCaricamento).not.toHaveBeenCalled()
      expect(esito.giaPresente).toBe(true)
      expect(copie.righe[0]).toMatchObject({
        identificativoEnte: 'copia-trovata',
        stato: 'CARICATA',
        xfirSha256: null,
      })
    })

    it('non trovata: l esito incerto risale (503 dal controller), nulla registrato, nessun secondo POST', async () => {
      const f = fir()
      const { uc, client, copie } = costruisci(f, {
        avvio: new EsitoIncertoEnteError(),
        elenco: [],
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
      expect(copie.righe).toHaveLength(0)
    })

    it('ricerca fallita: l esito incerto risale, nulla registrato', async () => {
      const f = fir()
      const { uc, client, copie } = costruisci(f, { avvio: new EsitoIncertoEnteError(500) })
      client.elencaCopieDigitaliCaricate.mockRejectedValue(new Error('rete giu'))
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
      expect(copie.righe).toHaveLength(0)
    })
  })

  it('400 senza una copia presso l ente: 409 COPIA_RIFIUTATA_DALL_ENTE col motivo, nulla registrato', async () => {
    const f = fir()
    const { uc, copie } = costruisci(f, {
      avvio: new RentriApiError(400, 'Modello dati non valido', 'xFIR non valido', false),
    })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_RIFIUTATA_DALL_ENTE' },
      message: expect.stringContaining('xFIR non valido'),
    })
    expect(copie.righe).toHaveLength(0)
  })

  it('esito con errore: 409 COPIA_RIFIUTATA_DALL_ENTE con i messaggi, nulla registrato', async () => {
    const f = fir()
    const { uc, copie } = costruisci(f, {
      esito: { errore: true, validazione: [{ campo: 'xfir', codice_messaggio: 'XFIR_KO' }] },
    })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_RIFIUTATA_DALL_ENTE' },
    })
    expect(copie.righe).toHaveLength(0)
  })

  it('403/404 dell ente: 409 COPIA_NON_CONSENTITA', async () => {
    const f = fir()
    const { uc } = costruisci(f, { avvio: new RentriApiError(403, 'Forbidden', undefined, false) })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_NON_CONSENTITA' },
    })
  })

  it('polling non concluso: 409 COPIA_ELABORAZIONE_NON_CONCLUSA, nulla registrato', async () => {
    const f = fir()
    const { uc, copie } = costruisci(f, {
      esito: new PollingNonConclusoError('(2) in attesa'),
    })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_ELABORAZIONE_NON_CONCLUSA' },
    })
    expect(copie.righe).toHaveLength(0)
  })

  it('esito senza identificativo: lo trova fra le copie caricate; se non c e, COPIA_ESITO_ILLEGGIBILE', async () => {
    const f = fir()
    const ok = costruisci(f, {
      esito: { errore: false },
      elenco: [{ numero_fir: 'BCDFG000001BC', identificativo: 'trovata' }],
    })
    expect((await ok.uc.execute(cmd(f))).copia.identificativoEnte).toBe('trovata')
    const ko = costruisci(f, { esito: { errore: false } })
    await expect(ko.uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: { rule: 'COPIA_ESITO_ILLEGGIBILE' },
    })
  })

  it.each([
    ['COPIA_ELABORAZIONE_NON_CONCLUSA', { esito: new PollingNonConclusoError('(2) in attesa') }],
    ['COPIA_ESITO_ILLEGGIBILE', { esito: { errore: false } }],
  ])('%s: dice da quando riprovare, come la finestra dei 10 minuti', async (rule, opzioni) => {
    const f = fir()
    const { uc, registro } = costruisci(f, opzioni)

    const e = await uc.execute(cmd(f)).catch(x => x)

    const da = new Date(registro[0].createdAt.getTime() + 10 * 60_000).toLocaleTimeString('it-IT', {
      timeZone: 'Europe/Rome',
      hour: '2-digit',
      minute: '2-digit',
    })
    expect(e.metadata.rule).toBe(rule)
    expect(e.metadata.details).toContain(`Riprova dalle ${da}`)
    expect(e.metadata.details).not.toContain('qualche istante')
  })

  it('errore imprevisto dell ente: si propaga e non registra', async () => {
    const f = fir()
    const { uc, copie } = costruisci(f, { avvio: new Error('rete giu') })
    await expect(uc.execute(cmd(f))).rejects.toThrow('rete giu')
    expect(copie.righe).toHaveLength(0)
  })

  it('FIR bloccato all invio (importato): rifiutato prima di ogni rete', async () => {
    const f = fir()
    ;(f as any)._bloccatoInvio = true
    const { uc, client } = costruisci(f)
    await expect(uc.execute(cmd(f))).rejects.toThrow()
    expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
  })

  it('DomainException ha il rule nei metadata (sanity)', () => {
    expect(DomainException.businessRuleViolation('X', 'y').metadata?.rule).toBe('X')
  })

  describe('tentativo di invio: scritto prima del POST, chiuso solo su un rifiuto certo', () => {
    const conStatus = (status: number) => Object.assign(new Error('x'), { status })

    it('l’avvio è scritto PRIMA del POST', async () => {
      const f = fir()
      const { uc, client, azioni } = costruisci(f)
      let primaDelPost: string[] = []
      client.caricaCopiaDigitale.mockImplementation(async () => {
        primaDelPost = azioni()
        return { transazioneId: 'tx-1' }
      })

      await uc.execute(cmd(f))

      expect(primaDelPost).toEqual([AVVIATO])
      expect(azioni()).toEqual([AVVIATO, CHIUSO])
    })

    it('se l’avvio non si scrive la copia non parte', async () => {
      const f = fir()
      const { uc, client, audit } = costruisci(f)
      audit.mockRejectedValue(new Error('db'))

      await expect(uc.execute(cmd(f))).rejects.toThrow('db')
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
    })

    it.each([
      ['400 del POST', { avvio: conStatus(400) }],
      ['403 del POST', { avvio: conStatus(403) }],
      ['404 del POST', { avvio: conStatus(404) }],
      ['richiesta mai partita', { avvio: segnaRichiestaNonPartita(new Error('certificato')) }],
      ['esito con errore', { esito: { errore: true } }],
    ])('%s: il tentativo si chiude', async (_, opzioni) => {
      const f = fir()
      const { uc, azioni } = costruisci(f, opzioni)

      await expect(uc.execute(cmd(f))).rejects.toBeDefined()

      expect(azioni()).toEqual([AVVIATO, CHIUSO])
    })

    it.each([401, 413, 415, 422, 423, 429])(
      '%s del POST: l’ente non ha elaborato, il tentativo si chiude e basta riprovare',
      async status => {
        const f = fir()
        const { uc, client, azioni } = costruisci(f)
        client.caricaCopiaDigitale.mockRejectedValueOnce(conStatus(status))

        await expect(uc.execute(cmd(f))).rejects.toMatchObject({ status })
        expect(azioni()).toEqual([AVVIATO, CHIUSO])

        await expect(uc.execute(cmd(f))).resolves.toMatchObject({ giaPresente: false })
      }
    )

    it.each([408, 409, 500])('%s del POST: non è un rifiuto certo, resta aperto', async status => {
      const f = fir()
      const { uc, azioni } = costruisci(f, { avvio: conStatus(status) })

      await expect(uc.execute(cmd(f))).rejects.toBeDefined()

      expect(azioni()).toEqual([AVVIATO])
    })

    it('429 leggendo l’esito di un POST accettato: il tentativo resta aperto', async () => {
      const f = fir()
      const { uc, azioni } = costruisci(f, { esito: conStatus(429) })

      await expect(uc.execute(cmd(f))).rejects.toBeDefined()

      expect(azioni()).toEqual([AVVIATO])
    })

    it.each([403, 404])(
      '%s leggendo l’esito di un POST accettato: il tentativo resta aperto',
      async status => {
        const f = fir()
        const { uc, azioni } = costruisci(f, { esito: conStatus(status) })

        await expect(uc.execute(cmd(f))).rejects.toBeDefined()

        expect(azioni()).toEqual([AVVIATO])
      }
    )

    it('chiusura non scritta: resta l’errore dell’invio e il tentativo resta aperto', async () => {
      const f = fir()
      const { uc, audit, azioni } = costruisci(f, { avvio: conStatus(403) })
      const scrivi = audit.getMockImplementation()!
      audit.mockImplementation(async (arg: any) => {
        if (arg.data.action === CHIUSO) throw new Error('db')
        return scrivi(arg)
      })

      await expect(uc.execute(cmd(f))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_NON_CONSENTITA' },
      })
      expect(azioni()).toEqual([AVVIATO])
    })

    it('ente che accetta ma copia non registrata: tentativo aperto e niente secondo invio a caldo', async () => {
      const f = fir()
      const { uc, client, copie, azioni } = costruisci(f)
      jest.spyOn(copie, 'registra').mockRejectedValueOnce(new Error('db'))

      await expect(uc.execute(cmd(f))).rejects.toThrow('db')
      expect(azioni()).toEqual([AVVIATO])

      await expect(uc.execute(cmd(f))).rejects.toMatchObject({
        metadata: { rule: 'COPIA_INVIO_IN_ATTESA' },
      })
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
    })

    it('meno di 10 minuti e copia assente: si attende, con l’ora da cui riprovare', async () => {
      const f = fir()
      const { uc, client, registro } = costruisci(f)
      tentativoAperto(registro, f, 4)
      const da = new Date(registro[0].createdAt.getTime() + 10 * 60_000).toLocaleTimeString(
        'it-IT',
        { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }
      )

      const e = await uc.execute({ ...cmd(f), tentativoConfermato: 'tentativo-1' }).catch(x => x)

      expect(e.metadata.rule).toBe('COPIA_INVIO_IN_ATTESA')
      expect(e.metadata.details).toContain(`dalle ${da}`)
      expect(client.elencaCopieDigitaliCaricate).toHaveBeenCalled()
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
    })

    it.each([
      ['senza conferma', undefined],
      ['con la conferma di un altro tentativo', 'tentativo-0'],
    ])('oltre 10 minuti, %s: domanda con l’id del tentativo', async (_, tentativoConfermato) => {
      const f = fir()
      const { uc, client, registro } = costruisci(f)
      tentativoAperto(registro, f)

      const e = await uc.execute({ ...cmd(f), tentativoConfermato }).catch(x => x)

      expect(e.metadata).toMatchObject({
        rule: 'COPIA_INVIO_PRECEDENTE_DA_CONFERMARE',
        conferma: { tentativo: 'tentativo-1' },
      })
      expect(e.metadata.details).toContain('può essere arrivato')
      expect(client.caricaCopiaDigitale).not.toHaveBeenCalled()
    })

    it('con la conferma di quel tentativo parte, e quella conferma non vale per il successivo', async () => {
      const f = fir()
      const { uc, client, registro, azioni } = costruisci(f, {
        avvio: new EsitoIncertoEnteError(503),
      })
      tentativoAperto(registro, f)
      const comando = { ...cmd(f), tentativoConfermato: 'tentativo-1' }

      await expect(uc.execute(comando)).rejects.toBeDefined()
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
      expect(azioni()).toEqual([AVVIATO, CHIUSO, AVVIATO])

      await expect(uc.execute(comando)).rejects.toMatchObject({
        metadata: { rule: 'COPIA_INVIO_IN_ATTESA' },
      })
      expect(client.caricaCopiaDigitale).toHaveBeenCalledTimes(1)
    })
  })
})
