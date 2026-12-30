import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { FirBloccatoAllInvioError } from '../../domain/fir/guardia-invio-rentri'
import { DomainException } from '../../domain/shared/domain-exception'
import {
  RentriApiError,
  RispostaRentriInattesaError,
} from '../../infrastructure/rentri/rentri-http-resilienza'
import { TrasmettiFirPericolosoUseCase } from './trasmetti-fir-pericoloso.use-case'
import { TrasmissioniRentriInMemoria } from './trasmissioni-rentri.in-memoria'
import { MOTIVO_ESITO_INCERTO } from './trasmissioni-rentri.port'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'
import { EsitoIncertoEnteError } from '../../infrastructure/rentri/esito-incerto.error'

/** Unitario di `TrasmettiFirPericolosoUseCase` (FIR in viaggio P12): ente e archivi simulati, nessuna rete. */
describe('TrasmettiFirPericolosoUseCase', () => {
  const TENANT = 'tenant-1'
  const PIVA_NOSTRA = '01234567890'
  const PIVA_ALTRA = '09876543210'
  const SITO = 'OP1234ABC000002-AB0002'
  const SITO_PRODUTTORE = 'OP9999XYZ000009-ZZ9999'
  const NUMERO = 'BCDFG000001BC'
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xfir')])
  const FORMULARIO = { dati_partenza: { numero_fir: NUMERO } }

  type Ruolo = 'produttore' | 'trasportatore' | 'destinatario' | 'nessuno'

  function fir(
    opzioni: {
      ruolo?: Ruolo
      stato?: any
      cer?: string
      hp?: string
      legato?: boolean
    } = {}
  ): FIR {
    const ruolo = opzioni.ruolo ?? 'destinatario'
    const parte = (r: Ruolo) => ({
      ragioneSociale: `${r} SRL`,
      partitaIva: ruolo === r ? PIVA_NOSTRA : PIVA_ALTRA,
    })
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: {
        cerCode: opzioni.cer ?? '150110*',
        quantita: 100,
        caratteristichePericolo: opzioni.hp,
      },
      produttore: parte('produttore'),
      trasportatore: parte('trasportatore'),
      destinatario: parte('destinatario'),
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    if (opzioni.legato !== false) f.markRENTRISynced(NUMERO)
    const stato = opzioni.stato === undefined ? 'Accettato' : opzioni.stato
    if (stato && opzioni.legato !== false) f.applyRentriStato(stato)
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
      destinatarioCorrente?: boolean
      sede?: { numIscrSito: string } | null
      avvio?: any
      esito?: any
      invio?: any
      vidimato?: boolean
      /** Risposta di `elencaTrasmissioni` (o un errore) per la ricerca dopo un esito incerto. */
      elenco?: any
    } = {}
  ) {
    const firRepo = { findById: jest.fn().mockResolvedValue(f) }
    const client = {
      estraiDatiXfir: jest.fn(),
      attendiEsitoEstrazione: jest.fn(),
      inviaTrasmissione: jest.fn(),
      elencaTrasmissioni: jest.fn(),
    }
    if (opzioni.elenco instanceof Error) client.elencaTrasmissioni.mockRejectedValue(opzioni.elenco)
    else
      client.elencaTrasmissioni.mockResolvedValue(
        opzioni.elenco ?? {
          risultati: [],
          paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 },
        }
      )
    if (opzioni.avvio instanceof Error) client.estraiDatiXfir.mockRejectedValue(opzioni.avvio)
    else client.estraiDatiXfir.mockResolvedValue(opzioni.avvio ?? { transazioneId: 'tx-1' })
    if (opzioni.esito instanceof Error)
      client.attendiEsitoEstrazione.mockRejectedValue(opzioni.esito)
    else
      client.attendiEsitoEstrazione.mockResolvedValue(
        opzioni.esito ?? { errore: false, validazione: [], esito: { formulario: FORMULARIO } }
      )
    if (opzioni.invio instanceof Error) client.inviaTrasmissione.mockRejectedValue(opzioni.invio)
    else
      client.inviaTrasmissione.mockResolvedValue(
        opzioni.invio === undefined ? { identificativo: 'tr-ente-1' } : opzioni.invio
      )
    const xfir = new XfirRentriInMemoria()
    const scarica = {
      execute: jest.fn().mockImplementation(async () => {
        await xfir.salva(TENANT, f!.id, {
          numeroFir: NUMERO,
          contenuto: ZIP,
          sha256: 'a'.repeat(64),
          nomeFile: 'x.zip',
          statoFormulario: f!.rentriStatoFormulario ?? null,
          origine: 'MANUALE',
        })
      }),
    }
    const trasmissioni = new TrasmissioniRentriInMemoria()
    const unita = {
      getPrincipale: jest
        .fn()
        .mockResolvedValue(opzioni.sede === undefined ? { numIscrSito: SITO } : opzioni.sede),
      listForTenant: jest.fn().mockResolvedValue([
        { numIscrSito: SITO, attiva: true },
        { numIscrSito: 'OP1234ABC000003-AB0003', attiva: true },
      ]),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(opzioni.moduli ?? ['rentri']) }
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: PIVA_NOSTRA }),
      },
      activityLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
      rentriNumeroVidimato: {
        findFirst: jest.fn().mockResolvedValue(opzioni.vidimato ? { id: 'v-1' } : null),
      },
    }
    const destinatarioCorrente = {
      aziendaEDestinatario: jest.fn().mockResolvedValue(opzioni.destinatarioCorrente ?? false),
    }
    const uc = new TrasmettiFirPericolosoUseCase(
      firRepo as any,
      client as any,
      scarica as any,
      xfir,
      trasmissioni,
      unita as any,
      moduli as any,
      prisma as any,
      destinatarioCorrente as any,
      logger,
      { intervalloMs: 1, maxTentativi: 2 }
    )
    return { uc, client, xfir, scarica, trasmissioni, prisma, destinatarioCorrente, unita }
  }

  const cmd = (f: FIR, extra: object = {}) => ({ firId: f.id, tenantId: TENANT, ...extra })

  /** Ripete la richiesta confermando ciò che la domanda ha mostrato. */
  async function confermata(
    uc: TrasmettiFirPericolosoUseCase,
    f: FIR,
    extra: object = {}
  ): Promise<ReturnType<typeof cmd>> {
    const domanda: any = await uc.execute(cmd(f, extra)).catch(x => x)
    expect(domanda.metadata?.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
    return cmd(f, { ...extra, confermaSede: domanda.metadata.conferma })
  }

  /** Una conferma che copre tutte le righe di ora: per provare che nemmeno con quella si passa. */
  const diTutto = (trasmissioni: TrasmissioniRentriInMemoria, principale: string) => ({
    confermaSede: {
      principale,
      tentativi: trasmissioni.righe.map(r => r.id),
      nonVerificate: [SITO, principale],
      presenti: [],
    },
  })

  async function regola(promessa: Promise<unknown>): Promise<string | undefined> {
    try {
      await promessa
    } catch (e) {
      return e instanceof DomainException ? (e.metadata?.rule as string) : `altro: ${String(e)}`
    }
    return undefined
  }

  it("estrae i dati dall'ultimo xFIR e li trasmette cosi' come l'ente li ha estratti", async () => {
    const f = fir()
    const { uc, client, trasmissioni, scarica } = costruisci(f)
    const esito = await uc.execute(cmd(f, { utenteId: 'u-1' }))

    expect(scarica.execute).toHaveBeenCalledTimes(1) // archivio vuoto: lo scarica prima
    expect(client.estraiDatiXfir).toHaveBeenCalledWith(
      SITO,
      NUMERO,
      ZIP.toString('base64'),
      undefined,
      TENANT
    )
    expect(client.attendiEsitoEstrazione).toHaveBeenCalledWith(
      'tx-1',
      { intervalloMs: 1, maxTentativi: 2 },
      TENANT
    )
    expect(client.inviaTrasmissione).toHaveBeenCalledWith(SITO, FORMULARIO, undefined, TENANT)
    expect(esito.trasmissione).toMatchObject({
      stato: 'TRASMESSA',
      identificativoEnte: 'tr-ente-1',
      numIscrSito: SITO,
      numeroFir: NUMERO,
      codiceEer: '150110*',
      transazioneEstrazioneId: 'tx-1',
      xfirSha256: 'a'.repeat(64),
      utenteId: 'u-1',
    })
    expect(esito.sostituita).toBeNull()
    expect(trasmissioni.righe).toHaveLength(1)
  })

  it('accetta anche un formulario con HP su un codice senza asterisco', async () => {
    const f = fir({ cer: '150106', hp: 'HP4' })
    const { uc } = costruisci(f)
    expect((await uc.execute(cmd(f))).trasmissione.stato).toBe('TRASMESSA')
  })

  it('FIR non pericoloso, non legato, bloccato o di un altro tenant: nessuna chiamata all’ente', async () => {
    const npe = fir({ cer: '150106' })
    const a = costruisci(npe)
    expect(await regola(a.uc.execute(cmd(npe)))).toBe('TRASMISSIONE_NON_PERICOLOSO')
    expect(a.client.estraiDatiXfir).not.toHaveBeenCalled()

    const nl = fir({ legato: false })
    expect(await regola(costruisci(nl).uc.execute(cmd(nl)))).toBe('FIR_NON_LEGATO_RENTRI')

    const f = fir()
    ;(f as any)._bloccatoInvio = true
    const b = costruisci(f)
    await expect(b.uc.execute(cmd(f))).rejects.toBeInstanceOf(FirBloccatoAllInvioError)

    const c = costruisci(fir())
    await expect(c.uc.execute({ firId: 'x', tenantId: 'altro' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(c.client.estraiDatiXfir).not.toHaveBeenCalled()
  })

  it('modulo RENTRI non attivo, unita locale mancante, stato non finale, azienda estranea: rifiutati prima della rete', async () => {
    const f = fir()
    expect(await regola(costruisci(f, { moduli: [] }).uc.execute(cmd(f)))).toBe('MODULO_NON_ATTIVO')
    expect(await regola(costruisci(f, { sede: null }).uc.execute(cmd(f)))).toBe(
      'UNITA_LOCALE_MANCANTE'
    )
    const nf = fir({ stato: 'InserimentoAccettazione' })
    const a = costruisci(nf)
    expect(await regola(a.uc.execute(cmd(nf)))).toBe('TRASMISSIONE_STATO_NON_AMMESSO')
    const es = fir({ ruolo: 'nessuno' })
    const b = costruisci(es)
    expect(await regola(b.uc.execute(cmd(es)))).toBe('TRASMISSIONE_SOLO_SOGGETTI_DEL_FIR')
    expect(a.client.estraiDatiXfir).not.toHaveBeenCalled()
    expect(b.client.estraiDatiXfir).not.toHaveBeenCalled()
  })

  it('un FIR gia trasmesso chiede la conferma; con la conferma la nuova annulla e sostituisce la precedente', async () => {
    const f = fir()
    const { uc, trasmissioni, client } = costruisci(f)
    const prima = await uc.execute(cmd(f))
    client.inviaTrasmissione.mockResolvedValue({ identificativo: 'tr-ente-2' })

    expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')
    expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)

    const seconda = await uc.execute(cmd(f, { sostituisci: true }))
    expect(seconda.trasmissione).toMatchObject({
      stato: 'TRASMESSA',
      identificativoEnte: 'tr-ente-2',
    })
    expect(seconda.sostituita).toMatchObject({
      id: prima.trasmissione.id,
      stato: 'ANNULLATA',
      sostituitaDaId: seconda.trasmissione.id,
    })
    expect((await trasmissioni.inVigore(TENANT, f.id))?.id).toBe(seconda.trasmissione.id)
  })

  it.each([
    ['lo stesso identificativo', 'tr-ente-1', undefined],
    ['un identificativo diverso', 'tr-altro', 'TRASMISSIONE_ESITO_ILLEGGIBILE'],
  ])('riga già promossa da un’altra richiesta con %s', async (_, altrui, regolaAttesa) => {
    const f = fir()
    const { uc, trasmissioni } = costruisci(f)
    const promuovi = trasmissioni.segnaTrasmessa.bind(trasmissioni)
    jest.spyOn(trasmissioni, 'segnaTrasmessa').mockImplementation(async (tenantId, id) => {
      await promuovi(tenantId, id, altrui)
      return null
    })

    expect(await regola(uc.execute(cmd(f)))).toBe(regolaAttesa)
    expect(trasmissioni.righe[0]).toMatchObject({
      stato: 'TRASMESSA',
      identificativoEnte: altrui,
    })
  })

  describe('dopo il cambio della sede principale', () => {
    const NUOVA = 'OP1234ABC000003-AB0003'

    it('un FIR trasmesso dalla sede di prima non si ritrasmette senza conferma, e la sostituzione parte da lì', async () => {
      const f = fir()
      const { uc, client, trasmissioni, unita } = costruisci(f)
      const prima = await uc.execute(cmd(f))
      unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })
      client.inviaTrasmissione.mockResolvedValue({ identificativo: 'tr-ente-2' })

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)

      const seconda = await uc.execute(cmd(f, { sostituisci: true }))
      expect(client.inviaTrasmissione).toHaveBeenLastCalledWith(SITO, FORMULARIO, undefined, TENANT)
      expect(seconda.sostituita).toMatchObject({ id: prima.trasmissione.id, stato: 'ANNULLATA' })
      expect(trasmissioni.righe.filter(r => r.stato === 'TRASMESSA')).toHaveLength(1)
    })

    it('un tentativo ancora aperto sulla sede di prima blocca anche dalla nuova', async () => {
      const f = fir()
      const { uc, client, trasmissioni, unita } = costruisci(f)
      await trasmissioni.creaEstratta(TENANT, { firId: f.id, numeroFir: NUMERO, numIscrSito: SITO })
      unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_IN_CORSO')
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
    })

    it('un esito incerto scaduto si riprende dalla sua sede, non dalla nuova', async () => {
      const f = fir()
      const { uc, client, trasmissioni, unita } = costruisci(f)
      const incerta = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      await trasmissioni.segnaIncerta(TENANT, incerta.id, MOTIVO_ESITO_INCERTO)
      trasmissioni.righe[0].aggiornataIl = new Date(Date.now() - 11 * 60_000)
      unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })

      const esito = await uc.execute(cmd(f))

      expect(client.inviaTrasmissione).toHaveBeenCalledWith(SITO, FORMULARIO, undefined, TENANT)
      expect(esito.trasmissione.numIscrSito).toBe(SITO)
      expect(trasmissioni.righe.find(r => r.id === incerta.id)?.stato).toBe('ERRORE')
    })
  })

  describe('tentativo rimasto aperto su un’unità locale che non si può più usare', () => {
    const NUOVA = 'OP1234ABC000003-AB0003'
    const rifiutoEnte = () => new RentriApiError(403, 'Forbidden', undefined, false)

    async function apertaSuA(minuti = 11) {
      const f = fir()
      const prova = costruisci(f)
      const riga = await prova.trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      prova.trasmissioni.righe[0].aggiornataIl = new Date(Date.now() - minuti * 60_000)
      prova.unita.getPrincipale.mockResolvedValue({ numIscrSito: NUOVA })
      return { ...prova, f, riga }
    }

    it('l’ente rifiuta A: senza conferma non parte nulla e si legge perché', async () => {
      const { uc, client, trasmissioni, f } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(e.metadata.details).toContain(SITO)
      expect(e.metadata.details).toContain(NUOVA)
      expect(e.metadata.details).toContain('due volte')
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect(trasmissioni.righe).toHaveLength(1)
    })

    it('con la conferma si trasmette dalla principale, la riga vecchia va in ERRORE e resta l’audit', async () => {
      const { uc, client, trasmissioni, prisma, f, riga } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())

      const esito = await uc.execute(await confermata(uc, f, { utenteId: 'u-1' }))

      expect(client.inviaTrasmissione).toHaveBeenCalledWith(NUOVA, FORMULARIO, undefined, TENANT)
      expect(esito.trasmissione.numIscrSito).toBe(NUOVA)
      const vecchia = trasmissioni.righe.find(r => r.id === riga.id)!
      expect(vecchia.stato).toBe('ERRORE')
      expect(vecchia.errore).toContain('principale')
      expect(prisma.activityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: TENANT,
          userId: 'u-1',
          firId: f.id,
          action: 'RENTRI_TRASMISSIONE_SEDE_PRINCIPALE_CONFERMATA',
        }),
      })
    })

    const pagina = (risultati: unknown[]) => ({
      risultati,
      paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: risultati.length },
    })
    const voce = (identificativo: string, quando = new Date()) => ({
      identificativo,
      numero_fir: NUMERO,
      stato: 'Attivo',
      data_trasmissione: quando.toISOString(),
    })

    describe('«sostituisci» con un tentativo rimasto aperto', () => {
      /** Una trasmissione in vigore e, dopo, una sostituzione rimasta senza esito (finestra scaduta). */
      async function sostituzioneIncerta() {
        const f = fir()
        const prova = costruisci(f)
        await prova.uc.execute(cmd(f))
        const aperta = await prova.trasmissioni.creaEstratta(TENANT, {
          firId: f.id,
          numeroFir: NUMERO,
          numIscrSito: SITO,
        })
        await prova.trasmissioni.segnaIncerta(TENANT, aperta.id, MOTIVO_ESITO_INCERTO)
        const riga = prova.trasmissioni.righe.find(r => r.id === aperta.id)!
        riga.creataIl = new Date(Date.now() + 1000)
        riga.aggiornataIl = new Date(Date.now() - 11 * 60_000)
        prova.client.inviaTrasmissione.mockClear()
        prova.client.inviaTrasmissione.mockResolvedValue({ identificativo: 'tr-ente-3' })
        return { ...prova, f, riga }
      }

      it('l’ente l’aveva ricevuta: si registra e non si invia un’altra volta', async () => {
        const { uc, client, f, riga } = await sostituzioneIncerta()
        client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-ente-2')]))

        expect(await regola(uc.execute(cmd(f, { sostituisci: true })))).toBe(
          'TRASMISSIONE_GIA_PRESENTE'
        )
        expect(riga).toMatchObject({ stato: 'TRASMESSA', identificativoEnte: 'tr-ente-2' })
        expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      })

      it('l’ente non l’ha: la sostituzione confermata parte', async () => {
        const { uc, client, f } = await sostituzioneIncerta()

        const esito = await uc.execute(cmd(f, { sostituisci: true }))

        expect(client.elencaTrasmissioni).toHaveBeenCalled()
        expect(esito.trasmissione.identificativoEnte).toBe('tr-ente-3')
      })

      it('elenco non disponibile: non si invia', async () => {
        const { uc, client, f } = await sostituzioneIncerta()
        client.elencaTrasmissioni.mockRejectedValue(
          new RentriApiError(503, 'Service Unavailable', undefined, true)
        )

        await expect(uc.execute(cmd(f, { sostituisci: true }))).rejects.toMatchObject({
          status: 503,
        })
        expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      })

      it('elenco rifiutato: domanda, invio con la conferma, poi blocco finché la finestra è aperta', async () => {
        const { uc, client, f } = await sostituzioneIncerta()
        client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())
        const comando = await confermata(uc, f, { sostituisci: true })
        expect(client.inviaTrasmissione).not.toHaveBeenCalled()
        client.inviaTrasmissione.mockRejectedValue(new EsitoIncertoEnteError(503))

        await expect(uc.execute(comando)).rejects.toBeInstanceOf(EsitoIncertoEnteError)
        expect(await regola(uc.execute(comando))).toBe('TRASMISSIONE_IN_CORSO')
        expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      })

      it('un tentativo più vecchio di quella in vigore non si rilegge', async () => {
        const { uc, client, f, riga } = await sostituzioneIncerta()
        riga.creataIl = new Date(Date.now() - 3600_000)

        await uc.execute(cmd(f, { sostituisci: true }))

        expect(client.elencaTrasmissioni).not.toHaveBeenCalled()
        expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      })
    })

    it('A non più attiva ed elenco vuoto: la domanda non dice che non si può controllare', async () => {
      const { uc, client, unita, f } = await apertaSuA()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(e.metadata.details).toContain('non risulta alcuna trasmissione')
      expect(e.metadata.details).not.toContain('non si può controllare')
      expect(client.elencaTrasmissioni).toHaveBeenCalledWith(
        SITO,
        { numeroFir: NUMERO, stato: 'Attivo' },
        TENANT
      )
    })

    it('A non più attiva ma presso l’ente la trasmissione c’è: si adotta e non parte nulla, neanche con conferma', async () => {
      const { uc, client, unita, trasmissioni, f, riga } = await apertaSuA()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-ente-A')]))

      expect(await regola(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA))))).toBe(
        'TRASMISSIONE_GIA_PRESENTE'
      )

      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect(trasmissioni.righe.find(r => r.id === riga.id)).toMatchObject({
        stato: 'TRASMESSA',
        identificativoEnte: 'tr-ente-A',
      })
    })

    it('A leggibile con la trasmissione presente e invio che verrebbe rifiutato: si adotta senza inviare', async () => {
      const { uc, client, trasmissioni, f, riga } = await apertaSuA()
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-ente-A')]))
      client.inviaTrasmissione.mockRejectedValue(rifiutoEnte())

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')

      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect(trasmissioni.righe.find(r => r.id === riga.id)?.stato).toBe('TRASMESSA')
    })

    it('voci attive non attribuibili con certezza: la domanda le riporta con la data', async () => {
      const { uc, client, unita, trasmissioni, f } = await apertaSuA()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])
      const quando = new Date('2026-03-05T10:00:00Z')
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-vecchia', quando)]))

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(e.metadata.details).toContain(`risulta già una trasmissione da ${SITO} del 05/03/2026`)
      expect(e.metadata.details).toContain('due volte')
      expect(trasmissioni.righe[0].stato).toBe('ESTRATTA')
    })

    it('voci non attribuibili su un’altra unità ancora utilizzabile: si chiede, poi parte dall’unità scelta', async () => {
      const { uc, client, trasmissioni, prisma, f } = await apertaSuA(30)
      // Il tentativo su A è più vecchio: quello recente, sulla principale, decide da dove si invia.
      trasmissioni.righe[0].creataIl = new Date(Date.now() - 30 * 60_000)
      const recente = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: NUOVA,
      })
      trasmissioni.righe.find(r => r.id === recente.id)!.aggiornataIl = new Date(
        Date.now() - 11 * 60_000
      )
      client.elencaTrasmissioni.mockImplementation(async (sito: string) =>
        pagina(sito === SITO ? [voce('tr-vecchia', new Date('2026-03-05T10:00:00Z'))] : [])
      )

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(e.metadata.details).toContain(`da ${SITO} del 05/03/2026`)
      expect(e.metadata.details).toContain('due volte')
      expect(e.metadata.details).not.toContain('rifiuta')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()

      const esito = await uc.execute(await confermata(uc, f, { utenteId: 'u-1' }))

      expect(esito.trasmissione.numIscrSito).toBe(NUOVA)
      expect(prisma.activityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u-1',
          action: 'RENTRI_TRASMISSIONE_DOPPIONE_CONFERMATO',
        }),
      })
    })

    it('A non più attiva e l’ente risponde 503: blocco, anche con la conferma', async () => {
      const { uc, client, unita, f, trasmissioni } = await apertaSuA()
      unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])
      client.elencaTrasmissioni.mockRejectedValue(
        new RentriApiError(503, 'Service Unavailable', undefined, true)
      )

      await expect(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA)))).rejects.toMatchObject({
        status: 503,
      })
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('tentativi aperti su due unità: si leggono e si nominano entrambe', async () => {
      const ALTRA = 'OP1234ABC000004-AB0004'
      const { uc, client, trasmissioni, f } = await apertaSuA()
      const seconda = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: ALTRA,
      })
      trasmissioni.righe.find(r => r.id === seconda.id)!.aggiornataIl = new Date(
        Date.now() - 12 * 60_000
      )
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.details).toContain(SITO)
      expect(e.metadata.details).toContain(ALTRA)
      expect(client.elencaTrasmissioni.mock.calls.map(c => c[0]).sort()).toEqual([SITO, ALTRA])
    })

    it('la trasmissione può appartenere a un tentativo più vecchio dello stesso FIR', async () => {
      const { uc, client, trasmissioni, f, riga } = await apertaSuA()
      const recente = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      const vecchia = trasmissioni.righe.find(r => r.id === riga.id)!
      const nuova = trasmissioni.righe.find(r => r.id === recente.id)!
      vecchia.creataIl = new Date(Date.now() - 3 * 3600_000)
      nuova.creataIl = new Date(Date.now() - 3600_000)
      nuova.aggiornataIl = nuova.creataIl
      client.elencaTrasmissioni.mockResolvedValue(
        pagina([voce('tr-ente-A', new Date(Date.now() - 2 * 3600_000))])
      )

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')
      expect(vecchia).toMatchObject({ stato: 'TRASMESSA', identificativoEnte: 'tr-ente-A' })
    })

    it('«sostituisci» su un’unità che l’ente rifiuta: il messaggio rimanda al portale', async () => {
      const f = fir()
      const { uc, client } = costruisci(f)
      await uc.execute(cmd(f))
      client.estraiDatiXfir.mockRejectedValue(rifiutoEnte())

      const e: any = await uc.execute(cmd(f, { sostituisci: true })).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_NON_CONSENTITA')
      expect(e.metadata.details).toContain('portale RENTRI')
      expect(e.metadata.details).toContain(SITO)
    })

    it('il rifiuto della sede si riconosce dal codice, anche se il testo cambia', async () => {
      const { uc, client, trasmissioni, f } = await apertaSuA()
      const rifiutata = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      await trasmissioni.segnaErrore(
        TENANT,
        rifiutata.id,
        'testo riscritto',
        undefined,
        'TRASMISSIONE_NON_CONSENTITA'
      )

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('una riga vecchia senza codice si riconosce ancora dal testo', async () => {
      const { uc, client, trasmissioni, f } = await apertaSuA()
      const rifiutata = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: SITO,
      })
      await trasmissioni.segnaErrore(
        TENANT,
        rifiutata.id,
        "L'ente non consente a questa unità locale di trasmettere i dati di questo formulario."
      )

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('il rifiuto dell’ente lascia il codice sulla riga', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      client.estraiDatiXfir.mockRejectedValue(rifiutoEnte())

      await uc.execute(cmd(f)).catch(x => x)

      expect(trasmissioni.righe[0]).toMatchObject({
        stato: 'ERRORE',
        codiceErrore: 'TRASMISSIONE_NON_CONSENTITA',
      })
    })

    it('la domanda dice che cosa si conferma, e il vecchio booleano non basta', async () => {
      const { uc, client, f, riga } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())

      const e: any = await uc.execute(cmd(f, { confermaSedePrincipale: true })).catch(x => x)

      expect(e.metadata.conferma).toEqual({
        principale: NUOVA,
        tentativi: [riga.id],
        nonVerificate: [SITO],
        presenti: [],
      })
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it.each([
      ['un tentativo nuovo', { tentativi: ['altro'] }],
      ['un’altra principale', { principale: SITO }],
      ['un’unità non mostrata', { nonVerificate: [] }],
    ])('conferma che non copre lo stato di ora (%s): si chiede di nuovo', async (_, diverso) => {
      const { uc, client, f } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())
      const comando: any = await confermata(uc, f)

      const esito = await regola(
        uc.execute({ ...comando, confermaSede: { ...comando.confermaSede, ...diverso } })
      )

      expect(esito).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('una trasmissione comparsa presso l’ente dopo la domanda la fa rifare', async () => {
      const { uc, client, f } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())
      const comando = await confermata(uc, f)
      const vecchiaData = new Date(Date.now() - 3 * 3600_000)
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-altrui', vecchiaData)]))

      expect(await regola(uc.execute(comando))).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('un 5xx su A blocca anche con la conferma', async () => {
      const { uc, client, trasmissioni, f } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(
        new RentriApiError(503, 'Service Unavailable', undefined, true)
      )

      await expect(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA)))).rejects.toMatchObject({
        status: 503,
      })
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect(trasmissioni.righe[0].stato).toBe('ESTRATTA')
    })

    it('A legge ma rifiuta la trasmissione: si chiede conferma, poi si passa alla principale', async () => {
      const { uc, client, f } = await apertaSuA()
      client.estraiDatiXfir.mockImplementation(async (sito: string) => {
        if (sito === SITO) throw rifiutoEnte()
        return { transazioneId: 'tx-1' }
      })

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      const esito = await uc.execute(await confermata(uc, f))
      expect(esito.trasmissione.numIscrSito).toBe(NUOVA)
    })

    const elencoRifiutato = (status: number) =>
      new RispostaRentriInattesaError('elenco', status, undefined, undefined)

    /** A non più attiva ed elenco vuoto: con la conferma si invia dalla principale. */
    async function daConfermare() {
      const prova = await apertaSuA()
      prova.unita.listForTenant.mockResolvedValue([{ numIscrSito: SITO, attiva: false }])
      return prova
    }

    it('confermata ma l’invio dalla principale è rifiutato: il tentativo su A resta aperto e poi si adotta', async () => {
      const { uc, client, trasmissioni, f, riga } = await daConfermare()
      client.inviaTrasmissione.mockRejectedValue(rifiutoEnte())

      await regola(uc.execute(await confermata(uc, f)))
      expect(trasmissioni.righe.find(r => r.id === riga.id)?.stato).toBe('ESTRATTA')

      client.elencaTrasmissioni.mockImplementation(async (sito: string) =>
        pagina(sito === SITO ? [voce('tr-ente-A')] : [])
      )
      expect(await regola(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA))))).toBe(
        'TRASMISSIONE_GIA_PRESENTE'
      )
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
    })

    it('confermata ma l’invio dalla principale resta incerto: dopo la finestra si rileggono entrambe', async () => {
      const { uc, client, trasmissioni, f, riga } = await daConfermare()
      client.inviaTrasmissione.mockRejectedValue(new EsitoIncertoEnteError(503))

      await expect(uc.execute(await confermata(uc, f))).rejects.toBeInstanceOf(
        EsitoIncertoEnteError
      )
      expect(trasmissioni.righe.find(r => r.id === riga.id)?.stato).toBe('ESTRATTA')

      trasmissioni.righe.forEach(r => (r.aggiornataIl = new Date(Date.now() - 11 * 60_000)))
      client.elencaTrasmissioni.mockClear()
      await regola(uc.execute(cmd(f)))
      expect(client.elencaTrasmissioni.mock.calls.map(c => c[0]).sort()).toEqual([SITO, NUOVA])
    })

    it('se la chiusura del tentativo abbandonato non riesce, la trasmissione resta buona', async () => {
      const { uc, trasmissioni, f, riga } = await daConfermare()
      jest.spyOn(trasmissioni, 'segnaErrore').mockRejectedValue(new Error('deadlock'))
      logger.warn.mockClear()

      const esito = await uc.execute(await confermata(uc, f))

      expect(esito.trasmissione.stato).toBe('TRASMESSA')
      expect(trasmissioni.righe.find(r => r.id === riga.id)?.stato).toBe('ESTRATTA')
      expect(logger.warn).toHaveBeenCalled()
    })

    it('con un tentativo entro la finestra risponde subito «in corso», senza riscaricare l’xFIR', async () => {
      const { uc, client, scarica, f } = await apertaSuA(9)

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_IN_CORSO')
      expect(scarica.execute).not.toHaveBeenCalled()
      expect(client.elencaTrasmissioni).not.toHaveBeenCalled()
    })

    it('accettata dall’ente ma non registrata: al tentativo dopo si adotta quella, senza inviare', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      jest.spyOn(trasmissioni, 'segnaTrasmessa').mockRejectedValueOnce(new Error('deadlock'))
      await regola(uc.execute(cmd(f)))
      client.elencaTrasmissioni.mockResolvedValue(
        pagina([voce('tr-ente-1', new Date(Date.now() - 3600_000))])
      )

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')

      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      expect(trasmissioni.righe).toHaveLength(1)
      expect(trasmissioni.righe[0]).toMatchObject({
        stato: 'TRASMESSA',
        identificativoEnte: 'tr-ente-1',
      })
    })

    it('accettata senza identificativo: al tentativo dopo si rilegge la sua unità e si adotta', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, { invio: null })
      await regola(uc.execute(cmd(f)))
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-ente-7')]))

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')

      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      expect(trasmissioni.righe[0]).toMatchObject({
        stato: 'TRASMESSA',
        identificativoEnte: 'tr-ente-7',
      })
    })

    it.each([400, 409, 422])('elenco di A rifiutato con %s: si chiede conferma', async status => {
      const { uc, client, f } = await apertaSuA()
      client.elencaTrasmissioni.mockRejectedValue(elencoRifiutato(status))

      const e: any = await uc.execute(cmd(f)).catch(x => x)

      expect(e.metadata.rule).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      expect(e.metadata.details).toContain('non si può controllare')
    })

    it.each([401, 408, 423, 429])(
      'elenco di A con %s: blocco anche con la conferma',
      async status => {
        const { uc, client, f, trasmissioni } = await apertaSuA()
        client.elencaTrasmissioni.mockRejectedValue(elencoRifiutato(status))

        await expect(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA)))).rejects.toMatchObject({
          status,
        })
        expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      }
    )

    it('tentativo sulla principale con l’elenco rifiutato: si chiede, poi parte', async () => {
      const { uc, client, unita, f } = await apertaSuA()
      unita.getPrincipale.mockResolvedValue({ numIscrSito: SITO })
      client.elencaTrasmissioni.mockRejectedValue(elencoRifiutato(400))

      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_SEDE_DA_CONFERMARE')
      const esito = await uc.execute(await confermata(uc, f))
      expect(esito.trasmissione.numIscrSito).toBe(SITO)
    })

    it('la trasmissione adottata porta la data dell’ente', async () => {
      const { uc, client, trasmissioni, f } = await apertaSuA()
      const quando = new Date(Date.now() - 60_000)
      client.elencaTrasmissioni.mockResolvedValue(pagina([voce('tr-ente-A', quando)]))

      await regola(uc.execute(cmd(f)))

      expect(trasmissioni.righe[0].trasmessaIl).toEqual(quando)
    })

    it('entro la finestra di attesa resta «in corso», anche con la conferma', async () => {
      const { uc, client, f, trasmissioni } = await apertaSuA(5)
      client.elencaTrasmissioni.mockRejectedValue(rifiutoEnte())

      expect(await regola(uc.execute(cmd(f, diTutto(trasmissioni, NUOVA))))).toBe(
        'TRASMISSIONE_IN_CORSO'
      )
    })
  })

  describe('il messaggio «già trasmesso» dice da dove', () => {
    const NUOVA = 'OP1234ABC000003-AB0003'

    it('nomina l’unità locale, e dice se le trasmissioni in vigore sono su più unità', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f)
      await uc.execute(cmd(f))
      const una: any = await uc.execute(cmd(f)).catch(x => x)
      expect(una.metadata.details).toContain(SITO)
      expect(una.metadata.details).not.toContain(NUOVA)

      const altra = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: NUOVA,
      })
      await trasmissioni.segnaTrasmessa(TENANT, altra.id, 'tr-ente-9')
      const due: any = await uc.execute(cmd(f)).catch(x => x)
      expect(due.metadata.details).toContain(SITO)
      expect(due.metadata.details).toContain(NUOVA)
      expect(due.metadata.details).toContain('più unità locali')
    })
  })

  it('destinatario successivo (P8): riconosciuto come soggetto solo dopo le condizioni locali', async () => {
    const f = fir({ ruolo: 'nessuno' })
    const no = costruisci(f)
    expect(await regola(no.uc.execute(cmd(f)))).toBe('TRASMISSIONE_SOLO_SOGGETTI_DEL_FIR')
    expect(no.destinatarioCorrente.aziendaEDestinatario).toHaveBeenCalledWith(f, TENANT)

    const si = costruisci(f, { destinatarioCorrente: true })
    expect((await si.uc.execute(cmd(f))).trasmissione.stato).toBe('TRASMESSA')

    // Un soggetto gia riconosciuto in locale non costa una lettura dall'ente.
    const g = fir({ ruolo: 'destinatario' })
    const locale = costruisci(g)
    await locale.uc.execute(cmd(g))
    expect(locale.destinatarioCorrente.aziendaEDestinatario).not.toHaveBeenCalled()
  })

  it('l’ente accetta ma il registro non si aggiorna: identificativo nel log e nella riga, mai perso', async () => {
    const f = fir()
    const { uc, trasmissioni } = costruisci(f)
    jest.spyOn(trasmissioni, 'segnaTrasmessa').mockRejectedValue(new Error('deadlock'))
    logger.error.mockClear()
    expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_ESITO_ILLEGGIBILE')
    expect(trasmissioni.righe[0]).toMatchObject({
      stato: 'ERRORE',
      identificativoEnte: 'tr-ente-1',
    })
    expect(trasmissioni.righe[0].errore).toContain('tr-ente-1')
    const [, , meta] = logger.error.mock.calls[0]
    expect(meta).toMatchObject({ identificativoEnte: 'tr-ente-1', tenantId: TENANT, firId: f.id })
    expect(JSON.stringify(meta)).not.toContain(PIVA_NOSTRA)
  })

  it('segnaTrasmessa che restituisce null: stesso trattamento', async () => {
    const f = fir()
    const { uc, trasmissioni } = costruisci(f)
    jest.spyOn(trasmissioni, 'segnaTrasmessa').mockResolvedValue(null)
    expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_ESITO_ILLEGGIBILE')
    expect(trasmissioni.righe[0]).toMatchObject({
      stato: 'ERRORE',
      identificativoEnte: 'tr-ente-1',
    })
  })

  it('il 400 dell’estrazione porta il motivo dell’ente anche da un errore HTTP grezzo', async () => {
    const f = fir()
    const { uc } = costruisci(f, {
      avvio: Object.assign(new Error('Bad'), {
        response: { status: 400, data: { title: 'xFIR non valido', detail: 'firma assente' } },
      }),
    })
    await expect(uc.execute(cmd(f))).rejects.toMatchObject({
      metadata: {
        rule: 'TRASMISSIONE_ESTRAZIONE_RIFIUTATA',
        details: expect.stringContaining('firma assente'),
      },
    })
  })

  describe('per conto del produttore', () => {
    it('solo il primo trasportatore, con il numero nel formato dell’ente e vidimato alla sua azienda', async () => {
      const f = fir({ ruolo: 'trasportatore' })
      const ok = costruisci(f, { vidimato: true })
      const esito = await ok.uc.execute(cmd(f, { numIscrSitoProduttore: SITO_PRODUTTORE }))
      expect(ok.client.inviaTrasmissione).toHaveBeenCalledWith(
        SITO,
        FORMULARIO,
        { numIscrSitoProduttore: SITO_PRODUTTORE },
        TENANT
      )
      expect(esito.trasmissione.numIscrSitoProduttore).toBe(SITO_PRODUTTORE)
      expect(ok.prisma.rentriNumeroVidimato.findFirst).toHaveBeenCalledWith({
        where: { tenantId: TENANT, firId: f.id, numeroFir: NUMERO },
        select: { id: true },
      })
    })

    it('numero FIR non vidimato al trasportatore: rifiutato, nessuna chiamata all’ente', async () => {
      const f = fir({ ruolo: 'trasportatore' })
      const { uc, client } = costruisci(f, { vidimato: false })
      expect(await regola(uc.execute(cmd(f, { numIscrSitoProduttore: SITO_PRODUTTORE })))).toBe(
        'TRASMISSIONE_PER_CONTO_NON_AMMESSA'
      )
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
    })

    it('non e il primo trasportatore, o il numero e malformato: rifiutato', async () => {
      const dest = fir({ ruolo: 'destinatario' })
      expect(
        await regola(
          costruisci(dest, { vidimato: true }).uc.execute(
            cmd(dest, { numIscrSitoProduttore: SITO_PRODUTTORE })
          )
        )
      ).toBe('TRASMISSIONE_PER_CONTO_NON_AMMESSA')
      const tr = fir({ ruolo: 'trasportatore' })
      expect(
        await regola(
          costruisci(tr, { vidimato: true }).uc.execute(cmd(tr, { numIscrSitoProduttore: 'boh' }))
        )
      ).toBe('TRASMISSIONE_PRODUTTORE_NON_VALIDO')
    })
  })

  describe('trasmissione gia in corso (P12 B1)', () => {
    const seme = (trasmissioni: TrasmissioniRentriInMemoria, f: FIR, etaMs: number) =>
      trasmissioni
        .creaEstratta(TENANT, { firId: f.id, numeroFir: NUMERO, numIscrSito: SITO })
        .then(riga => {
          const r = trasmissioni.righe.find(x => x.id === riga.id)!
          r.creataIl = new Date(Date.now() - etaMs)
          r.aggiornataIl = r.creataIl
        })

    it('una ESTRATTA piu giovane di 10 minuti: 409 TRASMISSIONE_IN_CORSO, l ente non si chiama', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      await seme(trasmissioni, f, 60_000)
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_IN_CORSO')
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('una ESTRATTA piu vecchia di 10 minuti non blocca: si riparte', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      await seme(trasmissioni, f, 11 * 60_000)
      expect((await uc.execute(cmd(f))).trasmissione.stato).toBe('TRASMESSA')
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
    })

    it('due richieste in parallelo: una sola estrae e trasmette, l altra riceve 409', async () => {
      const f = fir()
      const { uc, client } = costruisci(f)
      const esiti = await Promise.allSettled([uc.execute(cmd(f)), uc.execute(cmd(f))])
      const riuscite = esiti.filter(e => e.status === 'fulfilled')
      const respinte = esiti.filter(e => e.status === 'rejected') as PromiseRejectedResult[]
      expect(riuscite).toHaveLength(1)
      expect(respinte).toHaveLength(1)
      expect((respinte[0].reason as DomainException).metadata?.rule).toBe('TRASMISSIONE_IN_CORSO')
      expect(client.estraiDatiXfir).toHaveBeenCalledTimes(1)
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
    })

    it('un altra richiesta trasmette mentre questa aspetta: 409, l ente non si chiama, nessuna sostituzione', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      // Simula B: ha letto inVigore=null, poi A ha trasmesso prima della riserva di B.
      const letta = trasmissioni.inVigore.bind(trasmissioni)
      let prima = true
      jest.spyOn(trasmissioni, 'inVigore').mockImplementation(async (...a) => {
        const r = await letta(...a)
        if (prima) {
          prima = false
          const e = await trasmissioni.creaEstratta(TENANT, {
            firId: f.id,
            numeroFir: NUMERO,
            numIscrSito: SITO,
          })
          await trasmissioni.segnaTrasmessa(TENANT, e.id, 'di-A')
        }
        return r
      })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_GIA_PRESENTE')
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect((await trasmissioni.inVigore(TENANT, f.id))?.identificativoEnte).toBe('di-A')
    })

    it('la transazione di estrazione si registra sulla riga', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f)
      await uc.execute(cmd(f))
      expect(trasmissioni.righe[0].transazioneEstrazioneId).toBe('tx-1')
    })
  })

  describe('esiti dell’ente', () => {
    it("estrazione rifiutata (errore: true): nessuna riga, nessun invio, messaggi dell'ente", async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, {
        esito: {
          errore: true,
          validazione: [{ campo: 'xfir', codice_messaggio: 'FIRMA_ASSENTE' }],
        },
      })
      await expect(uc.execute(cmd(f))).rejects.toMatchObject({
        metadata: {
          rule: 'TRASMISSIONE_ESTRAZIONE_RIFIUTATA',
          details: expect.stringContaining('FIRMA_ASSENTE'),
        },
      })
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      // Il tentativo resta tracciato: la riga riservata prima dell'estrazione passa a ERRORE e non blocca piu'.
      expect(trasmissioni.righe).toHaveLength(1)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ERRORE' })
    })

    it('estrazione senza i dati nell’esito: illeggibile, nulla da trasmettere', async () => {
      const f = fir()
      const { uc, client } = costruisci(f, { esito: { errore: false, esito: {} } })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_ESITO_ILLEGGIBILE')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
    })

    it('polling scaduto: elaborazione non conclusa, si riprova', async () => {
      const f = fir()
      const { uc } = costruisci(f, {
        esito: new PollingNonConclusoError('(2) in attesa'),
      })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_ELABORAZIONE_NON_CONCLUSA')
    })

    it('403 sull’estrazione: non consentita', async () => {
      const f = fir()
      const { uc } = costruisci(f, {
        avvio: new RentriApiError(403, 'Forbidden', undefined, false),
      })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_NON_CONSENTITA')
    })

    it("400 sull'invio: la riga resta come ERRORE con il motivo dell'ente", async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, {
        invio: new RentriApiError(400, 'Dati non validi', 'destinatario mancante', false),
      })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_RIFIUTATA_DALL_ENTE')
      expect(trasmissioni.righe).toHaveLength(1)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ERRORE' })
      expect(trasmissioni.righe[0].errore).toContain('destinatario mancante')
      expect(await trasmissioni.inVigore(TENANT, f.id)).toBeNull()
    })

    it("risposta senza identificativo: ERRORE, non si finge d'aver trasmesso", async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, { invio: { identificativo: null } })
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_ESITO_ILLEGGIBILE')
      expect(trasmissioni.righe[0].stato).toBe('ERRORE')
    })

    it('un errore imprevisto dell’invio lascia la riga in ERRORE e si propaga', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, { invio: new Error('rete giu') })
      await expect(uc.execute(cmd(f))).rejects.toThrow('rete giu')
      expect(trasmissioni.righe[0].stato).toBe('ERRORE')
    })

    it('una trasmissione fallita non toglie quella in vigore', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      const prima = await uc.execute(cmd(f))
      client.inviaTrasmissione.mockRejectedValue(new RentriApiError(400, 'No', 'no', false))
      expect(await regola(uc.execute(cmd(f, { sostituisci: true })))).toBe(
        'TRASMISSIONE_RIFIUTATA_DALL_ENTE'
      )
      expect((await trasmissioni.inVigore(TENANT, f.id))?.id).toBe(prima.trasmissione.id)
    })
  })

  describe('esito incerto dell invio (pila 6 A.3)', () => {
    const ora = () => new Date().toISOString()
    const voce = (identificativo: string, extra: object = {}) => ({
      identificativo,
      numero_fir: 'BCDFG-000001-BC',
      stato: 'Attivo',
      data_trasmissione: ora(),
      ...extra,
    })
    const pagina = (risultati: unknown[], totale = risultati.length) => ({
      risultati,
      paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: totale },
    })
    const incerto = () => new EsitoIncertoEnteError(503)

    it('un solo POST: l esito incerto non ritenta, cerca presso l ente e, senza candidati, lascia la riga ESTRATTA', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, { invio: incerto() })
      const e = await uc.execute(cmd(f)).catch(x => x)
      expect(e).toBeInstanceOf(EsitoIncertoEnteError)
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      expect(client.elencaTrasmissioni).toHaveBeenCalledWith(
        SITO,
        { numeroFir: NUMERO, stato: 'Attivo' },
        TENANT
      )
      expect(trasmissioni.righe).toHaveLength(1)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ESTRATTA', errore: 'esito incerto' })
      expect(await trasmissioni.inVigore(TENANT, f.id)).toBeNull()
    })

    it('doppio clic: nei 10 minuti successivi il secondo invio e bloccato (IN_CORSO) e l ente non e richiamato', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, { invio: incerto() })
      await uc.execute(cmd(f)).catch(() => undefined)
      // Anche se la riga era vecchia: segnaIncerta riporta aggiornata_il a adesso.
      client.inviaTrasmissione.mockClear()
      client.estraiDatiXfir.mockClear()
      expect(await regola(uc.execute(cmd(f)))).toBe('TRASMISSIONE_IN_CORSO')
      expect(client.inviaTrasmissione).not.toHaveBeenCalled()
      expect(client.estraiDatiXfir).not.toHaveBeenCalled()
      expect(trasmissioni.righe).toHaveLength(1)
    })

    it('una sola trasmissione attiva sconosciuta in locale e piu recente del tentativo: adottata', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([voce('tr-ente-77')]),
      })
      const esito = await uc.execute(cmd(f))
      expect(client.inviaTrasmissione).toHaveBeenCalledTimes(1)
      expect(esito.trasmissione).toMatchObject({
        stato: 'TRASMESSA',
        identificativoEnte: 'tr-ente-77',
      })
      expect((await trasmissioni.inVigore(TENANT, f.id))?.identificativoEnte).toBe('tr-ente-77')
    })

    it('piu candidati: nessuna adozione, riga ESTRATTA incerta', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([voce('tr-a'), voce('tr-b')]),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ESTRATTA', errore: 'esito incerto' })
    })

    it('un candidato piu vecchio del tentativo (meno 60 s), annullato, di un altro FIR o senza data non conta', async () => {
      const f = fir()
      const vecchia = new Date(Date.now() - 5 * 60 * 1000).toISOString()
      const { uc, trasmissioni } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([
          voce('tr-vecchia', { data_trasmissione: vecchia }),
          voce('tr-annullata', { stato: 'Annullato' }),
          voce('tr-altro-fir', { numero_fir: 'ZZZZZ000009ZZ' }),
          voce('tr-senza-data', { data_trasmissione: null }),
          voce('tr-senza-id', { identificativo: null }),
        ]),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      expect(trasmissioni.righe[0].stato).toBe('ESTRATTA')
    })

    it('una trasmissione gia nota in locale (anche annullata) non e un candidato', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f)
      const prima = await uc.execute(cmd(f))
      client.inviaTrasmissione.mockRejectedValue(incerto())
      client.elencaTrasmissioni.mockResolvedValue(
        pagina([voce(prima.trasmissione.identificativoEnte as string)])
      )
      await expect(uc.execute(cmd(f, { sostituisci: true }))).rejects.toBeInstanceOf(
        EsitoIncertoEnteError
      )
      expect((await trasmissioni.inVigore(TENANT, f.id))?.id).toBe(prima.trasmissione.id)
    })

    it('un tentativo dentro i 60 s di tolleranza (orologi dell ente indietro) vale', async () => {
      const f = fir()
      const poco = new Date(Date.now() - 30 * 1000).toISOString()
      const { uc } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([voce('tr-ente-5', { data_trasmissione: poco })]),
      })
      expect((await uc.execute(cmd(f))).trasmissione.identificativoEnte).toBe('tr-ente-5')
    })

    it('piu risultati di quelli letti (paginazione): ambiguo, nessuna adozione', async () => {
      const f = fir()
      const { uc } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([voce('tr-a')], 3),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
    })

    it('la ricerca presso l ente fallisce: si resta nell incertezza, senza nascondere l errore originale', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, {
        invio: incerto(),
        elenco: new Error('rete giu'),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ESTRATTA', errore: 'esito incerto' })
    })

    it('per conto del produttore la ricerca include le trasmissioni per conto', async () => {
      const f = fir({ ruolo: 'trasportatore' })
      const { uc, client } = costruisci(f, { invio: incerto(), vidimato: true })
      await uc.execute(cmd(f, { numIscrSitoProduttore: SITO_PRODUTTORE })).catch(() => undefined)
      expect(client.elencaTrasmissioni).toHaveBeenCalledWith(
        SITO,
        { numeroFir: NUMERO, stato: 'Attivo', includiTrasportatorePerContoProduttore: true },
        TENANT
      )
    })

    it('segnaIncerta che fallisce non maschera l esito incerto', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, { invio: incerto() })
      jest.spyOn(trasmissioni, 'segnaIncerta').mockRejectedValue(new Error('db giu'))
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
    })

    it('i messaggi persistiti e loggati non contengono identificativi dell ente', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([voce('tr-ente-1'), voce('tr-ente-2')]),
      })
      await uc.execute(cmd(f)).catch(() => undefined)
      expect(JSON.stringify([trasmissioni.righe[0].errore, logger.warn.mock.calls])).not.toMatch(
        /tr-ente-|tx-1/
      )
    })

    it('B1: una trasmissione successiva riuscita chiude come ERRORE «superata» le righe incerte dello stesso FIR e sito', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, { invio: incerto() })
      await uc.execute(cmd(f)).catch(() => undefined)
      expect(trasmissioni.righe[0]).toMatchObject({ stato: 'ESTRATTA', errore: 'esito incerto' })
      // La finestra di 10 minuti e' scaduta: si puo' ritrasmettere.
      trasmissioni.righe[0].aggiornataIl = new Date(Date.now() - 11 * 60 * 1000)
      client.inviaTrasmissione.mockResolvedValue({ identificativo: 'tr-ente-9' })
      await uc.execute(cmd(f))
      const incerta = trasmissioni.righe.find(r => r.id === trasmissioni.righe[0].id)!
      expect(incerta.stato).toBe('ERRORE')
      expect(incerta.errore).toMatch(/superata/i)
      expect((await trasmissioni.inVigore(TENANT, f.id))?.identificativoEnte).toBe('tr-ente-9')
    })

    it('B2: per conto del produttore si adotta solo la trasmissione con il sito oggetto del produttore', async () => {
      const f = fir({ ruolo: 'trasportatore' })
      const propria = voce('tr-propria', {
        sito_oggetto_trasmissione: { num_iscr_sito: SITO },
      })
      const { uc } = costruisci(f, {
        invio: incerto(),
        vidimato: true,
        elenco: pagina([propria]),
      })
      await expect(
        uc.execute(cmd(f, { numIscrSitoProduttore: SITO_PRODUTTORE }))
      ).rejects.toBeInstanceOf(EsitoIncertoEnteError)

      const f2 = fir({ ruolo: 'trasportatore' })
      const giusta = voce('tr-per-conto', {
        sito_oggetto_trasmissione: { num_iscr_sito: SITO_PRODUTTORE },
      })
      const ok = costruisci(f2, { invio: incerto(), vidimato: true, elenco: pagina([giusta]) })
      const esito = await ok.uc.execute(cmd(f2, { numIscrSitoProduttore: SITO_PRODUTTORE }))
      expect(esito.trasmissione.identificativoEnte).toBe('tr-per-conto')
    })

    it('B2: senza produttore, una trasmissione di un altro sito oggetto non e un candidato', async () => {
      const f = fir()
      const { uc } = costruisci(f, {
        invio: incerto(),
        elenco: pagina([
          voce('tr-altro-sito', { sito_oggetto_trasmissione: { num_iscr_sito: SITO_PRODUTTORE } }),
        ]),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
    })

    describe('B3: date dell ente senza offset = ora di Roma', () => {
      const localeRoma = (d: Date) =>
        new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Europe/Rome',
          dateStyle: 'short',
          timeStyle: 'medium',
        })
          .format(d)
          .replace(' ', 'T')
      it('l ora di Roma senza offset, che e adesso, vale', async () => {
        const f = fir()
        const { uc } = costruisci(f, {
          invio: incerto(),
          elenco: pagina([voce('tr-ok', { data_trasmissione: localeRoma(new Date()) })]),
        })
        expect((await uc.execute(cmd(f))).trasmissione.identificativoEnte).toBe('tr-ok')
      })
      it('un orario senza offset che letto come Roma e un ora o due fa non vale', async () => {
        const f = fir()
        const utcSenzaZ = new Date().toISOString().replace(/\.\d+Z$/, '')
        const { uc } = costruisci(f, {
          invio: incerto(),
          elenco: pagina([voce('tr-no', { data_trasmissione: utcSenzaZ })]),
        })
        await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(EsitoIncertoEnteError)
      })
    })

    it('429 e 423 esauriti (l ente non ha elaborato) restano ERRORE come prima, nessuna ricerca', async () => {
      const f = fir()
      const { uc, client, trasmissioni } = costruisci(f, {
        invio: new RentriApiError(429, 'Troppe richieste', undefined, true),
      })
      await expect(uc.execute(cmd(f))).rejects.toBeInstanceOf(RentriApiError)
      expect(client.elencaTrasmissioni).not.toHaveBeenCalled()
      expect(trasmissioni.righe[0].stato).toBe('ERRORE')
    })
  })
})
