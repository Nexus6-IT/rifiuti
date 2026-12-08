import { NotFoundException } from '@nestjs/common'
import { AvviaVidimazioneScortaUseCase } from './avvia-vidimazione-scorta.use-case'
import {
  IStoreRecuperoVidimazione,
  StoreRecuperoVidimazioneInMemoria,
} from './avvia-vidimazione-scorta.recupero'
import { EsitoIncertoEnteError } from '../../../infrastructure/rentri/esito-incerto.error'
import { PollingNonConclusoError } from '../../../infrastructure/rentri/polling-non-concluso.error'

describe('AvviaVidimazioneScortaUseCase', () => {
  const TENANT = 'tenant-1'

  function build(
    overrides: { blocchiEsistenti?: unknown[]; store?: IStoreRecuperoVidimazione | null } = {}
  ) {
    const store =
      overrides.store === undefined ? new StoreRecuperoVidimazioneInMemoria() : overrides.store
    const vidimazioneClient = {
      vidimaFir: jest.fn(),
      attendiEsitoVidimazione: jest.fn(),
      elencaFirVidimati: jest.fn().mockResolvedValue({
        risultati: [],
        paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 },
      }),
      dettaglioFir: jest.fn().mockResolvedValue({ origine: 'Api' }),
      elencaBlocchi: jest.fn().mockResolvedValue({
        risultati: overrides.blocchiEsistenti ?? [{ codice_blocco: 'BLK-A' }],
        paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 },
      }),
    }
    const scortaRepo = {
      inserisciSeAssente: jest.fn().mockResolvedValue(true),
      massimoProgressivo: jest.fn().mockResolvedValue(null),
      progressiviNoti: jest.fn().mockResolvedValue(new Set<number>()),
    }
    const logger = {
      setContext: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ codiceFiscale: 'RSSMRA80A01H501U' }),
      },
    }
    return {
      useCase: new AvviaVidimazioneScortaUseCase(
        vidimazioneClient as any,
        scortaRepo as any,
        logger as any,
        prisma as any,
        undefined,
        { store, attesaMs: 0, tentativi: 3 }
      ),
      store: store as StoreRecuperoVidimazioneInMemoria,
      vidimazioneClient,
      scortaRepo,
      logger,
      prisma,
    }
  }

  function esitoOk(progressivo: number) {
    return {
      errore: false,
      transazione_id: `tx-${progressivo}`,
      esito: {
        progressivo,
        numero_fir: `FIR${progressivo}`,
        qr_code_bytes: 'YmFzZTY0',
        num_iscr_sito: 'OP1234ABC123456-RM1234',
        data_richiesta: '2026-09-11T10:00:00Z',
        codice_blocco: 'BLK-A',
      },
    }
  }

  it('vidima quantità richieste, una alla volta, e le persiste come DISPONIBILI', async () => {
    const { useCase, vidimazioneClient, scortaRepo } = build()
    vidimazioneClient.vidimaFir
      .mockResolvedValueOnce({ transazioneId: 'tx-1' })
      .mockResolvedValueOnce({ transazioneId: 'tx-2' })
      .mockResolvedValueOnce({ transazioneId: 'tx-3' })
    vidimazioneClient.attendiEsitoVidimazione
      .mockResolvedValueOnce(esitoOk(1))
      .mockResolvedValueOnce(esitoOk(2))
      .mockResolvedValueOnce(esitoOk(3))

    const risultato = await useCase.execute(TENANT, 'BLK-A', 3)

    expect(vidimazioneClient.vidimaFir).toHaveBeenCalledTimes(3)
    expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(3)
    expect(scortaRepo.inserisciSeAssente).toHaveBeenNthCalledWith(1, TENANT, {
      numIscrSito: 'OP1234ABC123456-RM1234',
      codiceBlocco: 'BLK-A',
      progressivo: 1,
      numeroFir: 'FIR1',
      qrCodeBytes: 'YmFzZTY0',
      dataVidimazione: new Date('2026-09-11T10:00:00Z'),
    })
    expect(risultato).toEqual({ richiesti: 3, riusciti: 3, falliti: 0, recuperati: 0 })
  })

  it('un fallimento su un numero non interrompe gli altri (isolamento per numero)', async () => {
    const { useCase, vidimazioneClient, scortaRepo } = build()
    vidimazioneClient.vidimaFir
      .mockResolvedValueOnce({ transazioneId: 'tx-1' })
      .mockRejectedValueOnce(new Error('RENTRI non raggiungibile'))
      .mockResolvedValueOnce({ transazioneId: 'tx-3' })
    vidimazioneClient.attendiEsitoVidimazione
      .mockResolvedValueOnce(esitoOk(1))
      .mockResolvedValueOnce(esitoOk(3))

    const risultato = await useCase.execute(TENANT, 'BLK-A', 3)

    expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(2)
    expect(risultato).toEqual({ richiesti: 3, riusciti: 2, falliti: 1, recuperati: 0 })
  })

  it('esito con errore=true non viene persistito come disponibile', async () => {
    const { useCase, vidimazioneClient, scortaRepo } = build()
    vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
    vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue({
      errore: true,
      transazione_id: 'tx-1',
      esito: null,
    })

    const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

    expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
    expect(risultato).toEqual({ richiesti: 1, riusciti: 0, falliti: 1, recuperati: 0 })
  })

  it('rifiuta con 404 un codiceBlocco inesistente presso l’ente, PRIMA di scrivere (fail-closed)', async () => {
    const { useCase, vidimazioneClient, scortaRepo } = build({ blocchiEsistenti: [] })

    await expect(useCase.execute(TENANT, 'BLK-INESISTENTE', 3)).rejects.toThrow(NotFoundException)

    expect(vidimazioneClient.vidimaFir).not.toHaveBeenCalled()
    expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
  })

  it('verifica l’esistenza del blocco presso l’ente prima di avviare la vidimazione', async () => {
    const { useCase, vidimazioneClient } = build({ blocchiEsistenti: [{ codice_blocco: 'BLK-A' }] })
    vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
    vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(1))

    await useCase.execute(TENANT, 'BLK-A', 1)

    expect(vidimazioneClient.elencaBlocchi).toHaveBeenCalledWith(
      'RSSMRA80A01H501U',
      { codiceBlocco: 'BLK-A', ancheDisattivi: true },
      TENANT
    )
  })

  describe('verificaBlocco (validazione preventiva usata dal controller, PRIMA del 202)', () => {
    it('rifiuta con 404 un codiceBlocco inesistente presso l’ente', async () => {
      const { useCase } = build({ blocchiEsistenti: [] })

      await expect(useCase.verificaBlocco(TENANT, 'BLK-INESISTENTE')).rejects.toThrow(
        NotFoundException
      )
    })

    it('risolve senza errori se il blocco esiste presso l’ente', async () => {
      const { useCase } = build({ blocchiEsistenti: [{ codice_blocco: 'BLK-A' }] })

      await expect(useCase.verificaBlocco(TENANT, 'BLK-A')).resolves.toBeUndefined()
    })

    it('un ente irraggiungibile (errore di comunicazione) è TRANSITORIO: non rifiuta la richiesta, si rimanda la verifica al ciclo di vidimazione', async () => {
      const { useCase, vidimazioneClient, logger } = build()
      vidimazioneClient.elencaBlocchi.mockRejectedValue(new Error('RENTRI non raggiungibile'))

      await expect(useCase.verificaBlocco(TENANT, 'BLK-A')).resolves.toBeUndefined()

      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('execute: un ente irraggiungibile durante la verifica preventiva non deve azzerare il lotto in silenzio', () => {
    it('se elencaBlocchi fallisce per un errore di comunicazione, si procede comunque al ciclo di vidimazione (che isola per-numero, come prima di R6)', async () => {
      const { useCase, vidimazioneClient, scortaRepo, logger } = build()
      vidimazioneClient.elencaBlocchi.mockRejectedValue(new Error('RENTRI non raggiungibile'))
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
      vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(1))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(risultato).toEqual({ richiesti: 1, riusciti: 1, falliti: 0, recuperati: 0 })
      expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(1)
      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('esito incerto: recupero dei numeri dall elenco dell ente (pila 6 A.4)', () => {
    const adesso = () => new Date().toISOString()
    const vidimato = (progressivo: number, extra: Record<string, unknown> = {}) => ({
      progressivo,
      numero_fir: `FIR${progressivo}`,
      qr_code_bytes: 'YmFzZTY0',
      num_iscr_sito: 'OP1234ABC123456-RM1234',
      codice_blocco: 'BLK-A',
      data_richiesta: adesso(),
      is_annullato: false,
      ...extra,
    })
    const elenco = (risultati: unknown[], pageCount = 1) => ({
      risultati,
      paging: { page: 1, pageSize: 100, pageCount, totalRecordCount: risultati.length },
    })

    it('polling scaduto: un solo POST per numero, poi il numero vidimato finisce nella scorta', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
      vidimazioneClient.attendiEsitoVidimazione.mockRejectedValue(
        new PollingNonConclusoError('in attesa dell’esito della vidimazione')
      )
      scortaRepo.massimoProgressivo.mockResolvedValue(4)
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(5)]))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(vidimazioneClient.vidimaFir).toHaveBeenCalledTimes(1)
      expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledWith(
        'BLK-A',
        expect.objectContaining({ progressivoIniziale: 5 }),
        TENANT
      )
      expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledWith(TENANT, {
        numIscrSito: 'OP1234ABC123456-RM1234',
        codiceBlocco: 'BLK-A',
        progressivo: 5,
        numeroFir: 'FIR5',
        qrCodeBytes: 'YmFzZTY0',
        dataVidimazione: expect.any(Date),
      })
      expect(risultato).toEqual({ richiesti: 1, riusciti: 0, falliti: 1, recuperati: 1 })
    })

    it('5xx sul POST (esito incerto): niente ritentativo, il numero eventualmente vidimato si recupera', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
      vidimazioneClient.attendiEsitoVidimazione.mockClear()
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(1)]))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(vidimazioneClient.vidimaFir).toHaveBeenCalledTimes(1)
      expect(vidimazioneClient.attendiEsitoVidimazione).not.toHaveBeenCalled()
      expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(1)
      expect(risultato.recuperati).toBe(1)
    })

    it('un buco nel lotto si recupera: il massimo e quello PRIMA del lotto, non quello a fine ciclo', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      scortaRepo.massimoProgressivo.mockResolvedValueOnce(4).mockResolvedValue(7)
      vidimazioneClient.vidimaFir
        .mockResolvedValueOnce({ transazioneId: 'tx-1' })
        .mockRejectedValueOnce(new EsitoIncertoEnteError(502))
        .mockResolvedValueOnce({ transazioneId: 'tx-3' })
      vidimazioneClient.attendiEsitoVidimazione
        .mockResolvedValueOnce(esitoOk(5))
        .mockResolvedValueOnce(esitoOk(7))
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(
        elenco([vidimato(5), vidimato(6), vidimato(7)])
      )
      // 5 e 7 sono gia in scorta (il lotto li ha inseriti): solo 6 e ignoto.
      scortaRepo.progressiviNoti.mockResolvedValue(new Set([5, 7]))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 3)

      expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledWith(
        'BLK-A',
        expect.objectContaining({ progressivoIniziale: 5 }),
        TENANT
      )
      expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledWith(
        TENANT,
        expect.objectContaining({ progressivo: 6 })
      )
      expect(risultato).toEqual({ richiesti: 3, riusciti: 2, falliti: 1, recuperati: 1 })
    })

    it('un numero piu vecchio del lotto (meno 60 s), annullato, incompleto o di un altro blocco non si inserisce', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError())
      const vecchio = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(
        elenco([
          vidimato(1, { data_richiesta: vecchio }),
          vidimato(2, { is_annullato: true }),
          vidimato(3, { qr_code_bytes: null }),
          vidimato(4, { numero_fir: null }),
          vidimato(5, { codice_blocco: 'BLK-ALTRO' }),
          vidimato(6, { data_richiesta: 'non-una-data' }),
        ])
      )

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
      expect(risultato.recuperati).toBe(0)
    })

    it('B3: una data senza offset si legge come ora di Roma, non nel fuso del processo', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError())
      // UTC adesso, scritto senza Z: come ora di Roma e 1-2 ore fa, quindi PRIMA del lotto.
      const utcSenzaZ = new Date().toISOString().replace(/\.\d+Z$/, '')
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(
        elenco([vidimato(1, { data_richiesta: utcSenzaZ })])
      )
      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)
      expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
      expect(risultato.recuperati).toBe(0)
    })

    it('un numero gia in scorta non conta come recuperato e non e un candidato', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(500))
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(1)]))
      scortaRepo.progressiviNoti.mockResolvedValue(new Set([1]))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
      expect(risultato.recuperati).toBe(0)
    })

    it('senza esiti incerti l elenco dell ente non viene letto', async () => {
      const { useCase, vidimazioneClient } = build()
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
      vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(1))

      await useCase.execute(TENANT, 'BLK-A', 1)

      expect(vidimazioneClient.elencaFirVidimati).not.toHaveBeenCalled()
    })

    it('un rifiuto definitivo dell ente (esito errore=true) non e un esito incerto', async () => {
      const { useCase, vidimazioneClient } = build()
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
      vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue({
        errore: true,
        transazione_id: 'tx-1',
        esito: null,
      })

      await useCase.execute(TENANT, 'BLK-A', 1)

      expect(vidimazioneClient.elencaFirVidimati).not.toHaveBeenCalled()
    })

    it('la lettura dell elenco fallisce: nessun errore al chiamante, recuperati = 0, errore loggato', async () => {
      const { useCase, vidimazioneClient, logger } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
      vidimazioneClient.elencaFirVidimati.mockRejectedValue(new Error('rete giu'))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(risultato).toEqual({ richiesti: 1, riusciti: 0, falliti: 1, recuperati: 0 })
      expect(logger.warn).toHaveBeenCalled()
    })

    it('legge tutte le pagine dell elenco', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir
        .mockRejectedValueOnce(new EsitoIncertoEnteError(503))
        .mockRejectedValueOnce(new EsitoIncertoEnteError(503))
      vidimazioneClient.elencaFirVidimati
        .mockResolvedValueOnce(elenco([vidimato(1)], 2))
        .mockResolvedValueOnce(elenco([vidimato(2)], 2))

      const risultato = await useCase.execute(TENANT, 'BLK-A', 2)

      expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledTimes(2)
      expect(vidimazioneClient.elencaFirVidimati.mock.calls[1][1]).toMatchObject({
        paging: { page: 2 },
      })
      expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(2)
      expect(risultato.recuperati).toBe(2)
    })

    it('B4: se l elenco supera il limite di pagine lo dice nel log', async () => {
      const { useCase, vidimazioneClient, logger } = build()
      vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
      vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([], 500))
      await useCase.execute(TENANT, 'BLK-A', 1)
      expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledTimes(20)
      expect(
        logger.warn.mock.calls.some((c: unknown[]) => /limite di pagine/i.test(String(c[0])))
      ).toBe(true)
    })

    it('B5: un numero gia inserito da un lotto concorrente non e un fallimento', async () => {
      const { useCase, vidimazioneClient, scortaRepo } = build()
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
      vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(1))
      scortaRepo.inserisciSeAssente.mockResolvedValue(false)

      const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

      expect(risultato).toEqual({ richiesti: 1, riusciti: 1, falliti: 0, recuperati: 0 })
    })

    it('i log non portano transazione ne blocco nel messaggio', async () => {
      const { useCase, vidimazioneClient, logger } = build()
      vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-segreta-9' })
      vidimazioneClient.attendiEsitoVidimazione.mockRejectedValue(
        new PollingNonConclusoError('in attesa dell’esito della vidimazione')
      )
      await useCase.execute(TENANT, 'BLK-A', 1)
      const messaggi = [
        ...logger.warn.mock.calls,
        ...logger.error.mock.calls,
        ...logger.info.mock.calls,
      ].map((c: unknown[]) => String(c[0]))
      for (const m of messaggi) expect(m).not.toMatch(/tx-segreta-9|BLK-A/)
    })

    describe('M1: solo numeri del lotto, di origine API, al massimo quanti gli esiti incerti', () => {
      it('un numero del portale dentro la finestra (origine Portale) non si adotta', async () => {
        const { useCase, vidimazioneClient, scortaRepo } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(8)]))
        vidimazioneClient.dettaglioFir.mockResolvedValue({ origine: 'Portale' })

        const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(vidimazioneClient.dettaglioFir).toHaveBeenCalledWith('BLK-A', 8, undefined, TENANT)
        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        expect(risultato.recuperati).toBe(0)
      })

      it('origine non determinabile (dettaglio in errore o senza origine): non si adotta, si logga', async () => {
        const { useCase, vidimazioneClient, scortaRepo, logger } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(8), vidimato(9)]))
        vidimazioneClient.dettaglioFir
          .mockRejectedValueOnce(new Error('rete giu'))
          .mockResolvedValueOnce({})

        const risultato = await useCase.execute(TENANT, 'BLK-A', 2)

        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        expect(risultato.recuperati).toBe(0)
        expect(logger.warn).toHaveBeenCalled()
      })

      it('piu numeri API di quanti esiti incerti: ambiguo, non si adotta nulla e si logga', async () => {
        const { useCase, vidimazioneClient, scortaRepo, logger, store } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(8), vidimato(9)]))

        const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        expect(risultato.recuperati).toBe(0)
        expect(logger.warn.mock.calls.some((c: unknown[]) => /ambigu/i.test(String(c[0])))).toBe(
          true
        )
        // Un'ambiguita' non si risolve rileggendo: nessun marcatore da riprendere.
        expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
      })

      it('con due esiti incerti si adottano fino a due numeri API', async () => {
        const { useCase, vidimazioneClient, scortaRepo } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(8), vidimato(9)]))
        const risultato = await useCase.execute(TENANT, 'BLK-A', 2)
        expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(2)
        expect(risultato.recuperati).toBe(2)
      })
    })

    describe('R1: un numero non verificabile sospende ogni adozione', () => {
      it('un candidato con dettaglio in errore e un altro numero Api: non si adotta nulla e il marcatore resta', async () => {
        const { useCase, vidimazioneClient, scortaRepo, store } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([vidimato(8), vidimato(9)]))
        vidimazioneClient.dettaglioFir
          .mockRejectedValueOnce(new Error('rete giu'))
          .mockResolvedValueOnce({ origine: 'Api' })

        const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        expect(risultato.recuperati).toBe(0)
        expect(await store.leggi(TENANT, 'BLK-A')).toMatchObject({ rimanenti: 1 })
      })

      it('oltre il limite di 50 dettagli: non si adotta nulla e il marcatore resta', async () => {
        const { useCase, vidimazioneClient, scortaRepo, store } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(
          elenco(Array.from({ length: 51 }, (_v, i) => vidimato(100 + i)))
        )

        const risultato = await useCase.execute(TENANT, 'BLK-A', 51)

        expect(vidimazioneClient.dettaglioFir.mock.calls.length).toBeLessThanOrEqual(50)
        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        expect(risultato.recuperati).toBe(0)
        expect(await store.leggi(TENANT, 'BLK-A')).toMatchObject({ rimanenti: 51 })
      })
    })

    describe('R3: avviso prima che un recupero irrisolto si perda', () => {
      it('un marcatore vicino alla scadenza (oltre 20 ore) lo segnala con tenant e blocco', async () => {
        const { useCase, vidimazioneClient, store, logger } = build()
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([]))
        await store.aggiungi(TENANT, 'BLK-A', {
          inizioLotto: Date.now() - 21 * 3600 * 1000,
          massimoPrima: 4,
          rimanenti: 1,
          creatoIl: Date.now() - 21 * 3600 * 1000,
        })

        await useCase.execute(TENANT, 'BLK-A', 0)

        const avviso = logger.warn.mock.calls.find((c: unknown[]) =>
          /sta per scadere/i.test(String(c[0]))
        )
        expect(avviso?.[1]).toMatchObject({ tenantId: TENANT, codiceBlocco: 'BLK-A' })
        expect(await store.leggi(TENANT, 'BLK-A')).not.toBeNull()
      })
    })

    describe('M2: il numero non ancora elaborato dall ente si ritrova al giro successivo (marcatore)', () => {
      it('polling scaduto sull ultimo numero, l elenco non lo contiene ancora: marcatore; al giro dopo compare e si adotta', async () => {
        const { useCase, vidimazioneClient, scortaRepo, store } = build()
        scortaRepo.massimoProgressivo.mockResolvedValue(4)
        vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
        vidimazioneClient.attendiEsitoVidimazione.mockRejectedValue(
          new PollingNonConclusoError('in attesa dell’esito della vidimazione')
        )
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([]))

        const primo = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(primo.recuperati).toBe(0)
        expect(scortaRepo.inserisciSeAssente).not.toHaveBeenCalled()
        const marcatore = await store.leggi(TENANT, 'BLK-A')
        expect(marcatore).toMatchObject({ massimoPrima: 4, rimanenti: 1 })
        // Nessuna rilettura ritardata quando il marcatore e salvato.
        expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledTimes(1)

        // Giro successivo (cron): il numero adesso c'e. Lo stesso lotto non fa altri POST: scorta gia piena.
        vidimazioneClient.vidimaFir.mockReset()
        vidimazioneClient.attendiEsitoVidimazione.mockReset()
        vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-2' })
        vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(6))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(
          elenco([vidimato(5, { data_richiesta: adesso() })])
        )
        const secondo = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledWith(
          TENANT,
          expect.objectContaining({ progressivo: 5, numeroFir: 'FIR5' })
        )
        expect(secondo.recuperati).toBe(1)
        expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
      })

      it('la stessa finestra del primo lotto: un numero richiesto prima del secondo lotto ma dentro il primo e adottato', async () => {
        const { useCase, vidimazioneClient, store } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([]))
        await useCase.execute(TENANT, 'BLK-A', 1)
        const m = await store.leggi(TENANT, 'BLK-A')
        expect(m?.inizioLotto).toBeLessThanOrEqual(Date.now())
        // 5 minuti dopo: il numero vidimato 3 minuti dopo l inizio del lotto e ancora della sua finestra.
        const dentro = new Date((m?.inizioLotto ?? 0) + 3 * 60 * 1000).toISOString()
        vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-9' })
        vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(9))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(
          elenco([vidimato(8, { data_richiesta: dentro })])
        )
        const secondo = await useCase.execute(TENANT, 'BLK-A', 1)
        expect(secondo.recuperati).toBe(1)
      })

      it('il marcatore ancora irrisolto si conserva (con i limiti) al giro successivo, e cade dopo 24 ore', async () => {
        const { useCase, vidimazioneClient, store, logger } = build()
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([]))
        await useCase.execute(TENANT, 'BLK-A', 1)
        // Secondo giro senza nuovi POST: il marcatore resta.
        vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-2' })
        vidimazioneClient.attendiEsitoVidimazione.mockResolvedValue(esitoOk(2))
        await useCase.execute(TENANT, 'BLK-A', 0)
        const m1 = await store.leggi(TENANT, 'BLK-A')
        expect(m1).toMatchObject({ rimanenti: 1 })
        // Oltre 24 ore: si rinuncia, con un avviso.
        await store.rimuovi(TENANT, 'BLK-A')
        await store.aggiungi(TENANT, 'BLK-A', {
          ...(m1 as object),
          creatoIl: Date.now() - 25 * 3600 * 1000,
        } as never)
        logger.warn.mockClear()
        await useCase.execute(TENANT, 'BLK-A', 0)
        expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
        // R3: l'abbandono si segnala con tenant e blocco (nessun dato del FIR).
        const avviso = logger.warn.mock.calls.find((c: unknown[]) =>
          /abbandonato/i.test(String(c[0]))
        )
        expect(avviso?.[1]).toMatchObject({ tenantId: TENANT, codiceBlocco: 'BLK-A' })
      })

      it('Redis non disponibile: riletture ritardate nel giro stesso, e l elenco che si popola dopo un po vale', async () => {
        const guasto: IStoreRecuperoVidimazione = {
          leggi: jest.fn().mockRejectedValue(new Error('redis giu')),
          aggiungi: jest.fn().mockRejectedValue(new Error('redis giu')),
          sottrai: jest.fn().mockRejectedValue(new Error('redis giu')),
          rimuovi: jest.fn().mockRejectedValue(new Error('redis giu')),
        }
        const { useCase, vidimazioneClient, scortaRepo } = build({ store: guasto })
        vidimazioneClient.vidimaFir.mockResolvedValue({ transazioneId: 'tx-1' })
        vidimazioneClient.attendiEsitoVidimazione.mockRejectedValue(
          new PollingNonConclusoError('in attesa dell’esito della vidimazione')
        )
        vidimazioneClient.elencaFirVidimati
          .mockResolvedValueOnce(elenco([])) // subito dopo il lotto: non c'e ancora
          .mockResolvedValueOnce(elenco([])) // prima rilettura: ancora no
          .mockResolvedValueOnce(elenco([vidimato(5)])) // seconda rilettura: c'e

        const risultato = await useCase.execute(TENANT, 'BLK-A', 1)

        expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledTimes(3)
        expect(scortaRepo.inserisciSeAssente).toHaveBeenCalledTimes(1)
        expect(risultato.recuperati).toBe(1)
      })

      it('senza Redis ne store: le riletture ritardate sono al massimo 3 e poi si rinuncia senza errore', async () => {
        const { useCase, vidimazioneClient } = build({ store: null })
        vidimazioneClient.vidimaFir.mockRejectedValue(new EsitoIncertoEnteError(503))
        vidimazioneClient.elencaFirVidimati.mockResolvedValue(elenco([]))
        const risultato = await useCase.execute(TENANT, 'BLK-A', 1)
        expect(vidimazioneClient.elencaFirVidimati).toHaveBeenCalledTimes(4) // subito + 3 riletture
        expect(risultato.recuperati).toBe(0)
      })
    })
  })
})
