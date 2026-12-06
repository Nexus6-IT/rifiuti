import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { FirBloccatoAllInvioError } from '../../domain/fir/guardia-invio-rentri'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { TrasmettiFirPericolosoUseCase } from './trasmetti-fir-pericoloso.use-case'
import { TrasmissioniRentriInMemoria } from './trasmissioni-rentri.in-memoria'
import { XfirRentriInMemoria } from './xfir-rentri.in-memoria'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'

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
    } = {}
  ) {
    const firRepo = { findById: jest.fn().mockResolvedValue(f) }
    const client = {
      estraiDatiXfir: jest.fn(),
      attendiEsitoEstrazione: jest.fn(),
      inviaTrasmissione: jest.fn(),
    }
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
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(opzioni.moduli ?? ['rentri']) }
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: PIVA_NOSTRA }),
      },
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
    return { uc, client, xfir, scarica, trasmissioni, prisma, destinatarioCorrente }
  }

  const cmd = (f: FIR, extra: object = {}) => ({ firId: f.id, tenantId: TENANT, ...extra })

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

    it('un altra unita locale dello stesso FIR non e bloccata', async () => {
      const f = fir()
      const { uc, trasmissioni } = costruisci(f)
      const altra = await trasmissioni.creaEstratta(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        numIscrSito: 'OP1234ABC000003-AB0003',
      })
      expect(altra.stato).toBe('ESTRATTA')
      expect((await uc.execute(cmd(f))).trasmissione.stato).toBe('TRASMESSA')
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
})
