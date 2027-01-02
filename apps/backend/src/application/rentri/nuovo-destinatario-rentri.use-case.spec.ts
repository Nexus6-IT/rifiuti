import { segnaRichiestaNonPartita } from '../../infrastructure/rentri/esito-incerto.error'
import { FIR, FIRStato, ParteFIR } from '../../domain/fir/aggregates/fir.aggregate'
import { TrasmissioneRentriIncertaError } from '../../infrastructure/rentri/rentri-api.client'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { EventiFirRentriInMemoria } from './eventi-fir-rentri.in-memoria'
import { DatoMancantePerRentriError } from './mappatura/mappa-parti'
import {
  NuovoDestinatarioRentriUseCase,
  tipoOperazioneNuovoDestinatario,
  tipoPrenotazioneInvioNuovoDestinatario,
} from './nuovo-destinatario-rentri.use-case'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'

/**
 * FIR in viaggio P8 — nuovo destinatario dopo un respingimento: lo indica il produttore o il trasportatore che ha
 * in carico il rifiuto, scelto dal registro. Disponibilita' decisa da `/azioni`. **Nessuno snapshot locale**
 * finche' l'ente non ha accettato: se rifiuta, o se l'esito e' incerto, la copia locale non nasce. Il destinatario
 * successivo NON sostituisce quello di partenza. Stesse difese di P4-P6: prenotazione dell'invio, riga INVIATA
 * prima del POST, POST mai ritentato, riconciliazione di un esito ignoto.
 */
describe('NuovoDestinatarioRentriUseCase', () => {
  const TENANT = 'tenant-p8-1'
  const FIR_ID = 'fir-p8-1'
  const NUMERO_FIR = 'BCDFGH00081ZH'
  const CF_TENANT = '01234567897'
  const CF_NUOVO = '01234567890'
  const DEST_ID = 'dest-nuovo'
  const CORPO = {
    denominazione: 'Recuperi Nord Srl',
    codice_fiscale: CF_NUOVO,
    indirizzo: { citta: { comune_id: '015146' }, indirizzo: 'Via Roma', civico: '1', cap: '20100' },
  }

  const parte = (partitaIva: string, codiceFiscale?: string): ParteFIR => ({
    ragioneSociale: 'Ditta',
    partitaIva,
    ...(codiceFiscale && { codiceFiscale }),
  })

  function creaFir(
    opzioni: { legato?: boolean; produttore?: ParteFIR; trasportatore?: ParteFIR } = {}
  ): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 10 },
      produttore: opzioni.produttore ?? parte('33333333335'),
      trasportatore: opzioni.trasportatore ?? parte(CF_TENANT),
      destinatario: parte('22222222226'),
    })
    Object.assign(fir, { _id: FIR_ID })
    fir.emetti('FIR-P8-000001', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
    if (opzioni.legato !== false) {
      fir.markRENTRISynced(NUMERO_FIR)
      fir.applyRentriStato('RespintoAccettatoParzialmente')
    }
    return fir
  }

  const risolto = (extra: Record<string, unknown> = {}) => ({
    destinatarioId: DEST_ID,
    sedeId: 'sede-1',
    denominazione: 'Recuperi Nord Srl',
    codiceFiscale: CF_NUOVO,
    indirizzo: 'Via Roma 1, 20100 Milano (MI)',
    corpo: CORPO,
    ...extra,
  })

  function ambiente(
    opzioni: {
      fir?: FIR
      azioni?: string[]
      esito?: Record<string, unknown>
      cfTenant?: string | null
      moduli?: string[]
      firma?: unknown
      statoEnte?: string
      /** `dati_destinazioni_successive` del dettaglio dell'ente (default: rispecchia lo storico). */
      successive?: unknown
      risolvi?: jest.Mock
    } = {}
  ) {
    const fir = opzioni.fir ?? creaFir()
    const eventi = new EventiFirRentriInMemoria()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const destinatari = new DestinatariSuccessiviInMemoria()
    const firRepository = { findById: jest.fn().mockResolvedValue(fir), save: jest.fn() }
    const getAzioni = {
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          azioni: (opzioni.azioni ?? ['NuovoDestinatario']).map(operazione => ({ operazione })),
        })
        .mockResolvedValue({
          azioni: [
            { operazione: 'AcquisizioneFirmaDestinatarioSuccessivo' },
            { operazione: 'Reset' },
          ],
        }),
    }
    const completa = {
      execute: jest
        .fn()
        .mockResolvedValue(
          opzioni.firma ?? { esito: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' }
        ),
    }
    function successiveDaStorico() {
      const accettate = eventi.righe.filter(
        r => r.operazione === 'NuovoDestinatario' && r.esito === 'ACCETTATA'
      )
      return accettate.map(r => ({
        destinatario: r.payload,
        accettazione: null,
        dati_firma: null,
      }))
    }
    const client = {
      inviaNuovoDestinatario: jest
        .fn()
        .mockResolvedValue(
          opzioni.esito ?? { errore: false, validazione: [], transazioneId: 'tr-nd-1' }
        ),
      leggiStato: jest.fn().mockResolvedValue({
        versione: 3,
        stato_formulario: opzioni.statoEnte ?? 'FirmaDestinatarioSuccessivo',
      }),
      leggiFormulario: jest.fn().mockImplementation(async () => ({
        stato_formulario: opzioni.statoEnte ?? 'FirmaDestinatarioSuccessivo',
        dati_destinazioni_successive:
          opzioni.successive === undefined ? successiveDaStorico() : opzioni.successive,
      })),
      leggiStatoTransazione: jest.fn().mockResolvedValue({ stato: 'NON_TROVATA' }),
    }
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          codiceFiscale: opzioni.cfTenant === undefined ? CF_TENANT : opzioni.cfTenant,
          partitaIva: undefined,
        }),
      },
    }
    const moduli = {
      moduliAttivi: jest.fn().mockResolvedValue(opzioni.moduli ?? ['fir', 'rentri']),
    }
    const risolvi = { risolvi: opzioni.risolvi ?? jest.fn().mockResolvedValue(risolto()) }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const useCase = new NuovoDestinatarioRentriUseCase(
      firRepository as any,
      getAzioni as any,
      client as any,
      completa as any,
      eventi,
      logger,
      sessioni,
      moduli as any,
      prisma as any,
      risolvi as any,
      destinatari
    )
    return {
      useCase,
      fir,
      eventi,
      sessioni,
      destinatari,
      firRepository,
      getAzioni,
      client,
      completa,
      risolvi,
      logger,
    }
  }

  const comando = (extra: Record<string, unknown> = {}) => ({
    firId: FIR_ID,
    tenantId: TENANT,
    destinatarioId: DEST_ID,
    utenteId: 'u1',
    ...extra,
  })

  async function nessunaRete(a: ReturnType<typeof ambiente>) {
    expect(a.getAzioni.execute).not.toHaveBeenCalled()
    expect(a.client.inviaNuovoDestinatario).not.toHaveBeenCalled()
    expect(a.completa.execute).not.toHaveBeenCalled()
    expect(await a.eventi.elenca(TENANT, FIR_ID)).toHaveLength(0)
    expect(a.destinatari.righe).toEqual([])
  }

  async function esitiInvio(a: ReturnType<typeof ambiente>) {
    const tutte = await a.eventi.elenca(TENANT, FIR_ID)
    return tutte
      .filter(r => r.operazione === 'NuovoDestinatario')
      .map(r => r.esito)
      .reverse()
  }

  async function invioNostroInSospeso(a: ReturnType<typeof ambiente>) {
    await a.eventi.registra({
      tenantId: TENANT,
      firId: FIR_ID,
      operazione: 'NuovoDestinatario',
      payload: CORPO,
      transazioneId: 'tr-sospeso',
      esito: 'ACCETTATA',
      dettaglioEnte: null,
      statoFormularioDopo: 'FirmaDestinatarioSuccessivo',
      utenteId: 'u1',
    })
  }

  describe('invia: precondizioni locali (prima di qualunque rete)', () => {
    it('FIR inesistente: 404; di un altro tenant: non autorizzato', async () => {
      const a = ambiente()
      a.firRepository.findById.mockResolvedValue(null)
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({ code: 'NOT_FOUND' })
      const b = ambiente()
      await expect(b.useCase.invia(comando({ tenantId: 'altro' }))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      })
      await nessunaRete(a)
      await nessunaRete(b)
    })

    it('FIR non legato: FIR_NON_LEGATO_RENTRI; modulo spento: MODULO_NON_ATTIVO', async () => {
      const a = ambiente({ fir: creaFir({ legato: false }) })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'FIR_NON_LEGATO_RENTRI' }),
      })
      const b = ambiente({ moduli: ['fir'] })
      await expect(b.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'MODULO_NON_ATTIVO' }),
      })
      await nessunaRete(a)
      await nessunaRete(b)
    })

    it('CF del tenant mancante: CF_TENANT_MANCANTE; non nel FIR: SOGGETTO_NON_NEL_FIR', async () => {
      const a = ambiente({ cfTenant: null })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'CF_TENANT_MANCANTE' }),
      })
      const b = ambiente({ cfTenant: '99999999999' })
      await expect(b.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_SOGGETTO_NON_NEL_FIR' }),
      })
      await nessunaRete(a)
      await nessunaRete(b)
    })

    it('puo indicarlo anche il produttore (non solo il trasportatore): il tenant e quello del produttore', async () => {
      const a = ambiente({
        fir: creaFir({ produttore: parte(CF_TENANT), trasportatore: parte('44444444440') }),
      })
      await expect(a.useCase.invia(comando())).resolves.toMatchObject({
        operazione: 'NuovoDestinatario',
      })
    })

    it('destinatario non del registro dell azienda: 404, nessuna rete', async () => {
      const { DomainException } = jest.requireActual('../../domain/shared/domain-exception')
      const a = ambiente({
        risolvi: jest.fn().mockRejectedValue(DomainException.notFound('Destinatario', DEST_ID)),
      })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await nessunaRete(a)
    })

    it('dato mancante nel registro (indirizzo, comune): NUOVO_DESTINATARIO_NON_VALIDO, nessuna rete', async () => {
      const a = ambiente({
        risolvi: jest
          .fn()
          .mockRejectedValue(new DatoMancantePerRentriError('destinatario', 'indirizzo.cap')),
      })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_NON_VALIDO' }),
      })
      await nessunaRete(a)
    })
  })

  describe('invia: /azioni decide', () => {
    it('NuovoDestinatario non proposto: OPERAZIONE_NON_DISPONIBILE, nessun POST, nessuna riga INVIATA', async () => {
      const a = ambiente({ azioni: ['Annotazione'] })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'OPERAZIONE_NON_DISPONIBILE' }),
      })
      expect(a.client.inviaNuovoDestinatario).not.toHaveBeenCalled()
      expect(await a.eventi.elenca(TENANT, FIR_ID)).toHaveLength(0)
    })

    it('firma gia in attesa di un nostro destinatario: NUOVO_DESTINATARIO_DA_FIRMARE, nessun POST', async () => {
      const a = ambiente({ azioni: ['AcquisizioneFirmaDestinatarioSuccessivo'] })
      await invioNostroInSospeso(a)
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_DA_FIRMARE' }),
      })
      expect(a.client.inviaNuovoDestinatario).not.toHaveBeenCalled()
    })

    it('firma in attesa non nostra: NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO', async () => {
      const a = ambiente({ azioni: ['AcquisizioneFirmaDestinatarioSuccessivo'] })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO' }),
      })
      expect(a.client.inviaNuovoDestinatario).not.toHaveBeenCalled()
    })
  })

  describe('invia: esito positivo dell ente', () => {
    it('POST con il corpo del contratto, snapshot locale DOPO l esito, evento INVIATA poi ACCETTATA', async () => {
      const a = ambiente()
      const esito = await a.useCase.invia(comando())

      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledWith(TENANT, NUMERO_FIR, CORPO)
      expect(esito).toMatchObject({
        operazione: 'NuovoDestinatario',
        statoFormulario: 'FirmaDestinatarioSuccessivo',
        destinatarioLocaleCreato: true,
        destinatario: { denominazione: 'Recuperi Nord Srl', codiceFiscale: CF_NUOVO },
      })
      expect(a.destinatari.righe).toHaveLength(1)
      expect(a.destinatari.righe[0]).toMatchObject({
        ordine: 1,
        codiceFiscale: CF_NUOVO,
        destinatarioId: DEST_ID,
        corpo: CORPO,
      })
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'ACCETTATA'])
    })

    it('lo snapshot e la chiave dell invio: la riga INVIATA', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())
      const inviata = a.eventi.righe.find(r => r.esito === 'INVIATA')
      expect(a.destinatari.righe[0].eventoInvioId).toBe(inviata?.id)
    })

    it('il FIR respinto (CONSEGNATO) torna IN_TRANSITO con l ente in FirmaDestinatarioSuccessivo', async () => {
      const a = ambiente()
      expect(a.fir.stato).toBe(FIRStato.CONSEGNATO)

      await a.useCase.invia(comando())

      expect(a.fir.stato).toBe(FIRStato.IN_TRANSITO)
      expect(a.fir.rentriStatoFormulario).toBe('FirmaDestinatarioSuccessivo')
      expect(a.firRepository.save).toHaveBeenCalled()
    })

    it('il destinatario di partenza del FIR non cambia', async () => {
      const a = ambiente()
      const prima = JSON.stringify(a.fir.destinatario)
      await a.useCase.invia(comando())
      expect(JSON.stringify(a.fir.destinatario)).toBe(prima)
    })

    it('snapshot non scrivibile: l operazione riesce, la nota lo dice, mai un errore dopo l ente', async () => {
      const a = ambiente()
      a.destinatari.errore = new Error('db giu')
      const esito = await a.useCase.invia(comando())
      expect(esito.destinatarioLocaleCreato).toBe(false)
      const accettata = a.eventi.righe.find(r => r.esito === 'ACCETTATA')
      expect(accettata?.dettaglioEnte).toMatch(/copia locale non salvata/)
    })

    it('rilettura dello stato fallita: l operazione riesce con statoFormulario null', async () => {
      const a = ambiente()
      a.client.leggiStato.mockRejectedValue(new Error('rete'))
      const esito = await a.useCase.invia(comando())
      expect(esito.statoFormulario).toBeNull()
      expect(a.destinatari.righe).toHaveLength(1)
    })

    it('la prenotazione dell invio si rilascia anche con l ente che rifiuta', async () => {
      const a = ambiente({
        esito: { errore: true, validazione: [{ campo: 'x' }], transazioneId: 't' },
      })
      await expect(a.useCase.invia(comando())).rejects.toBeDefined()
      expect(await a.sessioni.trovaAperta(TENANT, FIR_ID)).toBeNull()
    })
  })

  describe('invia: ente che rifiuta o esito incerto: nessuno snapshot', () => {
    it("validazione dell'ente (esito.errore): NUOVO_DESTINATARIO_RENTRI_RIFIUTATO, RIFIUTATA, nessuno snapshot", async () => {
      const a = ambiente({
        esito: { errore: true, validazione: [{ campo: 'codice_fiscale' }], transazioneId: 't1' },
      })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO' }),
      })
      expect(a.destinatari.righe).toEqual([])
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'RIFIUTATA'])
      expect(a.fir.stato).toBe(FIRStato.CONSEGNATO)
    })

    it('403 dell ente (non e il soggetto che ha in carico): RIFIUTATA, nessuno snapshot', async () => {
      const a = ambiente()
      a.client.inviaNuovoDestinatario.mockRejectedValue(
        new RentriApiError(403, 'Operazione non consentita', undefined, false)
      )
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO' }),
      })
      expect(a.destinatari.righe).toEqual([])
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'RIFIUTATA'])
    })

    it('POST senza risposta: NUOVO_DESTINATARIO_ESITO_INCERTO, INCERTA, nessuno snapshot, FIR invariato', async () => {
      const a = ambiente()
      a.client.inviaNuovoDestinatario.mockRejectedValue(
        new TrasmissioneRentriIncertaError('NESSUNA_RISPOSTA', undefined, 'nuovo destinatario')
      )
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_ESITO_INCERTO' }),
      })
      expect(a.destinatari.righe).toEqual([])
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA'])
      expect(a.fir.stato).toBe(FIRStato.CONSEGNATO)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('la riga INVIATA e scritta PRIMA del POST: se non si puo scrivere, il POST non parte', async () => {
      const a = ambiente()
      jest.spyOn(a.eventi, 'registra').mockRejectedValueOnce(new Error('db giu'))
      await expect(a.useCase.invia(comando())).rejects.toThrow('db giu')
      expect(a.client.inviaNuovoDestinatario).not.toHaveBeenCalled()
    })
  })

  describe('riconciliazione di un invio senza esito (verifica)', () => {
    async function conInvioIncerto(extra: Parameters<typeof ambiente>[0] = {}) {
      const a = ambiente(extra)
      a.client.inviaNuovoDestinatario.mockRejectedValue(
        new TrasmissioneRentriIncertaError('NESSUNA_RISPOSTA', undefined, 'nuovo destinatario')
      )
      await expect(a.useCase.invia(comando())).rejects.toBeDefined()
      return a
    }

    it('l ente mostra il destinatario: ACCETTATA riconciliata, snapshot una volta sola, FIR IN_TRANSITO', async () => {
      const a = await conInvioIncerto({
        successive: [{ destinatario: CORPO, accettazione: null, dati_firma: null }],
      })

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT, utenteId: 'u1' })

      expect(r).toEqual({
        operazione: 'NuovoDestinatario',
        esito: 'PRESENTE',
        destinatarioLocaleCreato: true,
        richiedeConferma: false,
      })
      expect(a.destinatari.righe).toHaveLength(1)
      expect(a.fir.stato).toBe(FIRStato.IN_TRANSITO)
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA', 'ACCETTATA'])
      // Una seconda verifica non ha piu nulla da verificare e non duplica.
      const di_nuovo = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })
      expect(di_nuovo.esito).toBe('NIENTE_DA_VERIFICARE')
      expect(a.destinatari.righe).toHaveLength(1)
    })

    it('l ente non mostra nulla ma la finestra non e passata: IN_VERIFICA, nessuna scrittura', async () => {
      const a = await conInvioIncerto({ successive: [] })
      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_IN_VERIFICA' }),
      })
      expect(a.destinatari.righe).toEqual([])
    })

    it('accettato da un altro prima della prenotazione: l esito si decide sullo storico riletto', async () => {
      const a = await conInvioIncerto({ successive: [] })
      const elenca = a.eventi.elenca.bind(a.eventi)
      jest.spyOn(a.eventi, 'elenca').mockImplementationOnce(async (t, f) => {
        const prima = await elenca(t, f)
        const pendente = a.eventi.righe.find(r => r.esito === 'INCERTA')!
        await a.eventi.registra({ ...pendente, esito: 'ACCETTATA', dettaglioEnte: null })
        return prima
      })

      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).resolves.toMatchObject({
        esito: 'NIENTE_DA_VERIFICARE',
        richiedeConferma: false,
      })
    })

    it('l ente non mostra nulla e la finestra e passata: ASSENTE, invio ancora aperto, nessuno snapshot', async () => {
      const a = await conInvioIncerto({ successive: [] })
      for (const r of a.eventi.righe) r.createdAt = new Date(Date.now() - 60 * 60 * 1000)

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('ASSENTE')
      expect(r.richiedeConferma).toBe(true)
      expect(a.destinatari.righe).toEqual([])
      // L'assenza non chiude l'invio: resta aperto.
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA'])
    })

    it('stesso destinatario gia presente da prima (stesso numero di voci): non e il nostro invio, ASSENTE', async () => {
      // L'ente ha 1 voce e WasteFlow ne ha gia registrata 1: la voce vista e quella vecchia.
      const a = await conInvioIncerto({
        successive: [{ destinatario: CORPO, accettazione: null, dati_firma: null }],
      })
      await a.destinatari.aggiungi(TENANT, FIR_ID, {
        destinatarioId: null,
        sedeId: null,
        denominazione: 'Vecchio',
        codiceFiscale: CF_NUOVO,
        numIscrSito: null,
        indirizzo: null,
        corpo: CORPO,
        eventoInvioId: 'evento-vecchio',
      })
      for (const r of a.eventi.righe) r.createdAt = new Date(Date.now() - 60 * 60 * 1000)

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('ASSENTE')
      expect(a.destinatari.righe).toHaveLength(1)
    })

    it('processo morto DOPO lo snapshot e PRIMA della riga ACCETTATA: la verifica la chiude senza duplicare ne segnare RIFIUTATA', async () => {
      const a = ambiente({
        successive: [{ destinatario: CORPO, accettazione: null, dati_firma: null }],
      })
      // Stato lasciato dal crash: riga INVIATA + snapshot gia' scritto con la sua chiave.
      const inviata = await a.eventi.registra({
        tenantId: TENANT,
        firId: FIR_ID,
        operazione: 'NuovoDestinatario',
        payload: CORPO,
        transazioneId: null,
        esito: 'INVIATA',
        dettaglioEnte: "in invio all'ente",
        statoFormularioDopo: null,
        utenteId: 'u1',
      })
      await a.destinatari.aggiungi(TENANT, FIR_ID, {
        destinatarioId: DEST_ID,
        sedeId: null,
        denominazione: 'Recuperi Nord Srl',
        codiceFiscale: CF_NUOVO,
        numIscrSito: null,
        indirizzo: null,
        corpo: CORPO,
        eventoInvioId: inviata.id,
      })

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('PRESENTE')
      expect(a.destinatari.righe).toHaveLength(1)
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'ACCETTATA'])
    })

    it('M1: transazione COMPLETATA con errore: RIFIUTATA subito, senza leggere il dettaglio ne bloccare con IN_VERIFICA', async () => {
      const a = await conInvioIncerto({ successive: [] })
      for (const r of a.eventi.righe) if (r.esito === 'INCERTA') r.transazioneId = 'tr-1'
      a.client.leggiStatoTransazione.mockResolvedValue({
        stato: 'COMPLETATA',
        esito: { errore: true, validazione: [{ campo: 'x' }], transazioneId: 'tr-1' },
      })

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('ASSENTE')
      expect(r.richiedeConferma).toBe(false)
      expect(a.destinatari.righe).toEqual([])
      expect((await esitiInvio(a)).slice(-1)).toEqual(['RIFIUTATA'])
    })

    it('M1: transazione COMPLETATA senza errore e ultima voce dell ente con la stessa identita: PRESENTE anche con il conteggio sfasato', async () => {
      const a = await conInvioIncerto({
        successive: [
          { destinatario: { codice_fiscale: '09876543210' }, accettazione: null, dati_firma: null },
          { destinatario: { codice_fiscale: '09876543211' }, accettazione: null, dati_firma: null },
          { destinatario: CORPO, accettazione: null, dati_firma: null },
        ],
      })
      for (const r of a.eventi.righe) if (r.esito === 'INCERTA') r.transazioneId = 'tr-1'
      a.client.leggiStatoTransazione.mockResolvedValue({
        stato: 'COMPLETATA',
        esito: { errore: false, validazione: [], transazioneId: 'tr-1' },
      })
      // WasteFlow ne ha registrato solo uno (gli altri due li ha indicati un altro soggetto).
      await a.destinatari.aggiungi(TENANT, FIR_ID, {
        destinatarioId: null,
        sedeId: null,
        denominazione: 'Vecchio',
        codiceFiscale: '09876543210',
        numIscrSito: null,
        indirizzo: null,
        corpo: {},
        eventoInvioId: 'evento-vecchio',
      })

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('PRESENTE')
      expect(a.destinatari.righe).toHaveLength(2)
    })

    it('M1: transazione conclusa e ultima voce dell ente di un altro: ALTRO_DESTINATARIO (nessun 409 permanente), l invio resta aperto', async () => {
      const a = await conInvioIncerto({
        successive: [
          { destinatario: { codice_fiscale: '09876543210' }, accettazione: null, dati_firma: null },
        ],
      })
      for (const r of a.eventi.righe) {
        if (r.esito === 'INCERTA') r.transazioneId = 'tr-1'
        r.createdAt = new Date(Date.now() - 60 * 60 * 1000)
      }
      a.client.leggiStatoTransazione.mockResolvedValue({
        stato: 'COMPLETATA',
        esito: { errore: false, validazione: [], transazioneId: 'tr-1' },
      })

      const r = await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })

      expect(r.esito).toBe('ALTRO_DESTINATARIO')
      expect(a.destinatari.righe).toEqual([])
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA'])
      expect((await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).esito).toBe(
        'ALTRO_DESTINATARIO'
      )
    })

    it('transazione ancora in elaborazione: IN_VERIFICA, nessuna lettura del dettaglio', async () => {
      const a = await conInvioIncerto()
      for (const r of a.eventi.righe) if (r.esito === 'INCERTA') r.transazioneId = 'tr-1'
      a.client.leggiStatoTransazione.mockResolvedValue({ stato: 'IN_ELABORAZIONE' })
      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_IN_VERIFICA' }),
      })
      expect(a.client.leggiFormulario).not.toHaveBeenCalled()
    })

    it('un nuovo invio dopo un incerto riconcilia PRIMA: con l ente che ha il destinatario non si reinvia', async () => {
      const a = await conInvioIncerto({
        successive: [{ destinatario: CORPO, accettazione: null, dati_firma: null }],
      })
      a.getAzioni.execute.mockResolvedValue({
        azioni: [{ operazione: 'AcquisizioneFirmaDestinatarioSuccessivo' }],
      })

      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_DA_FIRMARE' }),
      })
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
      expect(a.destinatari.righe).toHaveLength(1)
    })
  })

  describe('dopo un invio senza esito si ripete solo con conferma', () => {
    const altraVoce = {
      destinatario: { codice_fiscale: '09876543210' },
      accettazione: null,
      dati_firma: null,
    }
    const nostraVoce = { destinatario: CORPO, accettazione: null, dati_firma: null }

    async function conInvioPerso(
      successive: unknown[],
      opzioni: { eta?: number; transazioneId?: string } = {}
    ) {
      const a = ambiente({ successive })
      a.client.inviaNuovoDestinatario.mockRejectedValueOnce(
        new TrasmissioneRentriIncertaError(
          'NESSUNA_RISPOSTA',
          undefined,
          'nuovo destinatario',
          opzioni.transazioneId
        )
      )
      await expect(a.useCase.invia(comando())).rejects.toBeDefined()
      for (const r of a.eventi.righe) {
        r.createdAt = new Date(Date.now() - (opzioni.eta ?? 3600_000))
      }
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'NuovoDestinatario' }] })
      return a
    }
    const domanda = async (a: ReturnType<typeof ambiente>, extra: Record<string, unknown> = {}) => {
      const errore = await a.useCase.invia(comando(extra)).then(
        () => {
          throw new Error('attesa la domanda di conferma')
        },
        (e: { metadata: Record<string, any> }) => e
      )
      expect(errore.metadata?.rule).toBe('NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE')
      return errore
    }

    it('assente oltre la finestra: domanda senza POST; confermata, un POST con la traccia', async () => {
      const a = await conInvioPerso([])
      const errore = await domanda(a)
      expect(errore.metadata.details).toContain('può risultare due volte')
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA'])

      await a.useCase.invia(comando({ reinvioConfermato: errore.metadata.conferma }))

      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(2)
      expect(await esitiInvio(a)).toEqual(['INVIATA', 'INCERTA', 'INVIATA', 'ACCETTATA'])
      expect(a.eventi.righe[2].dettaglioEnte).toContain('nuovo invio confermato')
      expect(a.destinatari.righe).toHaveLength(1)
    })

    it('confermato e poi rifiutato con certezza: il tentativo vecchio resta aperto e si chiede ancora', async () => {
      const a = await conInvioPerso([])
      const { conferma } = (await domanda(a)).metadata
      a.client.inviaNuovoDestinatario.mockRejectedValueOnce(
        new RentriApiError(429, 'Troppe richieste', undefined, true)
      )
      await expect(a.useCase.invia(comando({ reinvioConfermato: conferma }))).rejects.toMatchObject(
        {
          metadata: { rule: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO' },
        }
      )
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'NuovoDestinatario' }] })
      expect((await domanda(a)).metadata.conferma.tentativo).toBe(conferma.tentativo)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(2)
    })

    it('una riga scritta mentre si legge l ente: la riconciliazione non la sovrascrive', async () => {
      const a = await conInvioPerso([{ destinatario: CORPO, accettazione: null, dati_firma: null }])
      const vero = a.client.leggiFormulario.getMockImplementation() as (
        ...x: unknown[]
      ) => Promise<unknown>
      let letture = 0
      a.client.leggiFormulario.mockImplementation(async (...x: unknown[]) => {
        if (++letture === 1) {
          await a.eventi.registra({
            tenantId: TENANT,
            firId: FIR_ID,
            operazione: 'NuovoDestinatario',
            payload: { numero_fir: 'UN-ALTRO' },
            transazioneId: null,
            esito: 'INCERTA',
            dettaglioEnte: 'altro processo',
            statoFormularioDopo: null,
            utenteId: 'u2',
          })
        }
        return vero(...x)
      })
      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_IN_VERIFICA' }),
      })
      expect(a.eventi.righe[a.eventi.righe.length - 1].dettaglioEnte).toBe('altro processo')
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('«Verifica con l ente» e poi invio: la domanda', async () => {
      const a = await conInvioPerso([])
      await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })
      await domanda(a)
    })

    it('conferma superata (l ente mostra un altro): si chiede di nuovo', async () => {
      const presso: unknown[] = []
      const a = await conInvioPerso(presso)
      const prima = (await domanda(a)).metadata.conferma
      presso.push(altraVoce)
      const dopo = (await domanda(a, { reinvioConfermato: prima })).metadata.conferma
      expect(dopo.pressoEnte).not.toBe(prima.pressoEnte)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['meno di 24 ore', 'NUOVO_DESTINATARIO_IN_VERIFICA', 24 * 3600_000 - 60_000],
      ['oltre 24 ore', 'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE', 24 * 3600_000 + 60_000],
    ])('transazione in elaborazione da %s: %s', async (_n, rule, eta) => {
      const a = await conInvioPerso([], { eta, transazioneId: 'tr-x' })
      a.client.leggiStatoTransazione.mockResolvedValue({ stato: 'IN_ELABORAZIONE' })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule }),
      })
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('stato della transazione illeggibile per sempre (403): «Verifica» risponde e l invio chiede', async () => {
      const a = await conInvioPerso([], { transazioneId: 'tr-403' })
      a.client.leggiStatoTransazione.mockRejectedValue(
        new RentriApiError(403, 'Forbidden', undefined, false)
      )
      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).resolves.toMatchObject({
        esito: 'ASSENTE',
      })
      await domanda(a)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    /** Dopo il tentativo incerto A, un invio di dati diversi (B) confermato e accettato. */
    async function sostituisciConB(a: ReturnType<typeof ambiente>) {
      const base = {
        tenantId: TENANT,
        firId: FIR_ID,
        operazione: 'NuovoDestinatario',
        payload: { ...CORPO, codice_fiscale: '09876543210' },
        transazioneId: null,
        dettaglioEnte: `nuovo invio confermato dopo il tentativo ${a.eventi.righe[1].id}. x`,
        statoFormularioDopo: null,
        utenteId: 'u1',
      }
      await a.eventi.registra({ ...base, esito: 'INVIATA' })
      await a.eventi.registra({ ...base, esito: 'ACCETTATA' })
    }

    it('A incerto, B confermato e accettato, di nuovo A: domanda su A, nessun POST', async () => {
      const a = await conInvioPerso([])
      await sostituisciConB(a)
      expect((await domanda(a)).metadata.conferma.tentativo).toBe(a.eventi.righe[1].id)
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('A sostituito compare presso l ente (non ultimo) dopo B: riconosciuto nostro, uno snapshot', async () => {
      const presso: unknown[] = []
      const a = await conInvioPerso(presso)
      await sostituisciConB(a)
      presso.push(nostraVoce, altraVoce)
      await a.destinatari.aggiungi(TENANT, FIR_ID, {
        destinatarioId: null,
        sedeId: null,
        denominazione: 'B',
        codiceFiscale: '09876543210',
        numIscrSito: null,
        indirizzo: null,
        corpo: {},
        eventoInvioId: 'evento-b',
      })
      await expect(a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).resolves.toMatchObject({
        esito: 'PRESENTE',
      })
      expect(a.destinatari.righe).toHaveLength(2)
    })

    it('voci dell ente illeggibili: la domanda lo dice e non afferma che non mostra nulla', async () => {
      const a = await conInvioPerso([{ destinatario: {} }])
      const errore = await domanda(a)
      expect(errore.metadata.details).toContain('non riesce a leggere')
      expect(errore.metadata.details).not.toContain('non mostra nessun')
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
    })

    it('transazione non trovata: la finestra non si salta', async () => {
      const a = await conInvioPerso([], { eta: 1000, transazioneId: 'tr-x' })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_IN_VERIFICA' }),
      })
    })

    it('la nostra voce non e l ultima: PRESENTE, uno snapshot solo, nessun secondo POST', async () => {
      const a = await conInvioPerso([nostraVoce, altraVoce])
      a.getAzioni.execute.mockResolvedValue({ azioni: [] })

      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_GIA_REGISTRATO' }),
      })

      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(1)
      expect(a.destinatari.righe).toHaveLength(1)
      expect((await a.useCase.verifica({ firId: FIR_ID, tenantId: TENANT })).esito).toBe(
        'NIENTE_DA_VERIFICARE'
      )
    })

    it.each([
      ['429 esaurito', new RentriApiError(429, 'Troppe richieste', undefined, true)],
      ['richiesta non partita', segnaRichiestaNonPartita(new Error('certificato scaduto'))],
    ])('%s: RIFIUTATA, al tentativo dopo nessuna domanda', async (_n, errore) => {
      const a = ambiente({ successive: [] })
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'NuovoDestinatario' }] })
      a.client.inviaNuovoDestinatario.mockRejectedValueOnce(errore)
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO' }),
      })
      await a.useCase.invia(comando())
      expect(a.client.inviaNuovoDestinatario).toHaveBeenCalledTimes(2)
    })
  })

  describe('firma', () => {
    it('con AcquisizioneFirmaDestinatarioSuccessivo in /azioni: una sola authorize, tipo DESTINATARIO_SUCCESSIVO, evento ACCETTATA', async () => {
      const a = ambiente({ azioni: ['AcquisizioneFirmaDestinatarioSuccessivo', 'Reset'] })
      const firma = await a.useCase.firma({ firId: FIR_ID, tenantId: TENANT, utenteId: 'u1' })

      expect(firma.esito).toBe('COMPLETATA')
      expect(a.completa.execute).toHaveBeenCalledTimes(1)
      expect(a.completa.execute).toHaveBeenCalledWith(
        expect.objectContaining({ tipoOperazione: tipoOperazioneNuovoDestinatario() })
      )
      expect((await a.eventi.elenca(TENANT, FIR_ID))[0]).toMatchObject({
        operazione: 'AcquisizioneFirmaDestinatarioSuccessivo',
        esito: 'ACCETTATA',
      })
    })

    it('senza la firma in /azioni: FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE, nessuna authorize', async () => {
      const a = ambiente()
      a.getAzioni.execute.mockReset().mockResolvedValue({ azioni: [{ operazione: 'Reset' }] })
      await expect(a.useCase.firma({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({
          rule: 'FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE',
        }),
      })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it('firma rifiutata dall ente: evento RIFIUTATA e l errore si propaga', async () => {
      const { DomainException } = jest.requireActual('../../domain/shared/domain-exception')
      const a = ambiente({ azioni: ['AcquisizioneFirmaDestinatarioSuccessivo', 'Reset'] })
      a.completa.execute.mockRejectedValue(
        DomainException.businessRuleViolation('FIRMA_RENTRI_RIFIUTATA', 'rifiutata')
      )
      await expect(a.useCase.firma({ firId: FIR_ID, tenantId: TENANT })).rejects.toBeDefined()
      expect((await a.eventi.elenca(TENANT, FIR_ID))[0].esito).toBe('RIFIUTATA')
    })

    it('un invio in corso (prenotazione viva) ha la precedenza: SESSIONE_FIRMA_IN_CORSO, nessuna authorize', async () => {
      const a = ambiente()
      await a.sessioni.prenota({
        tenantId: TENANT,
        firId: FIR_ID,
        tipoOperazione: tipoPrenotazioneInvioNuovoDestinatario(),
        scadenza: new Date(Date.now() + 60_000),
        utenteId: 'u2',
      })
      await expect(a.useCase.firma({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'SESSIONE_FIRMA_IN_CORSO' }),
      })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it('modulo spento: nessuna firma', async () => {
      const a = ambiente({ moduli: ['fir'] })
      await expect(a.useCase.firma({ firId: FIR_ID, tenantId: TENANT })).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'MODULO_NON_ATTIVO' }),
      })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })
  })

  describe('riprendiInvio', () => {
    it('prenotazione viva: SESSIONE_FIRMA_IN_CORSO; appesa: si chiude e si passa dalla firma', async () => {
      const a = ambiente()
      const viva = await a.sessioni.prenota({
        tenantId: TENANT,
        firId: FIR_ID,
        tipoOperazione: tipoPrenotazioneInvioNuovoDestinatario(),
        scadenza: new Date(Date.now() + 60_000),
        utenteId: 'u1',
      })
      await expect(
        a.useCase.riprendiInvio({ firId: FIR_ID, tenantId: TENANT, sessioneId: viva.id })
      ).rejects.toMatchObject({
        metadata: expect.objectContaining({ rule: 'SESSIONE_FIRMA_IN_CORSO' }),
      })

      const b = ambiente({ azioni: ['AcquisizioneFirmaDestinatarioSuccessivo', 'Reset'] })
      const appesa = await b.sessioni.prenota({
        tenantId: TENANT,
        firId: FIR_ID,
        tipoOperazione: tipoPrenotazioneInvioNuovoDestinatario(),
        scadenza: new Date(Date.now() - 1000),
        utenteId: 'u1',
      })
      const esito = await b.useCase.riprendiInvio({
        firId: FIR_ID,
        tenantId: TENANT,
        sessioneId: appesa.id,
      })
      expect(esito.esito).toBe('COMPLETATA')
      expect(b.completa.execute).toHaveBeenCalledTimes(1)
    })

    it('una sessione di un altro tipo non e una prenotazione di questo invio: 404', async () => {
      const a = ambiente()
      const altra = await a.sessioni.prenota({
        tenantId: TENANT,
        firId: FIR_ID,
        tipoOperazione: 'ANNOTAZIONE_INVIO',
        scadenza: new Date(Date.now() + 60_000),
        utenteId: 'u1',
      })
      await expect(
        a.useCase.riprendiInvio({ firId: FIR_ID, tenantId: TENANT, sessioneId: altra.id })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
  })
})
