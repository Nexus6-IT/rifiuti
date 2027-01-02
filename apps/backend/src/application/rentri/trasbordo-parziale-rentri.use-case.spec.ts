import { FIR, ParteFIR } from '../../domain/fir/aggregates/fir.aggregate'
import { Result } from '../../core/application/result'
import { TrasmissioneRentriIncertaError } from '../../infrastructure/rentri/rentri-api.client'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { EventiFirRentriInMemoria } from './eventi-fir-rentri.in-memoria'
import { SessioniFirmaRentriInMemoria } from './sessioni-firma-rentri.in-memoria'
import { DomainException } from '../../domain/shared/domain-exception'
import { DURATA_MASSIMA_FASE_ENTE_MS } from './completa-operazione-con-firma.use-case'
import { TrasbordoParzialeInMemoria } from './trasbordo-parziale.in-memoria'
import {
  TrasbordoParzialeRentriUseCase,
  tipoOperazioneTrasbordoParziale,
  tipoPrenotazioneInvioTrasbordoParziale,
} from './trasbordo-parziale-rentri.use-case'

/**
 * FIR in viaggio P7 - trasbordo parziale: il trasportatore che ha in carico il rifiuto ne passa una PARTE a un
 * altro trasportatore. Si crea un FIR FIGLIO (stesso rifiuto, quantita' trasbordata, numero vidimato dalla scorta,
 * produttore originario), lo si trasmette con `trasbordo_parziale_origine`, e SOLO POI si dichiara il trasbordo
 * sul formulario d'ORIGINE. Se il figlio non nasce, l'origine non si tocca; se l'origine rifiuta, il figlio resta
 * legato e segnalato «trasbordo non dichiarato».
 */
describe('TrasbordoParzialeRentriUseCase', () => {
  const TENANT = 'tenant-p7-1'
  const ORIGINE_ID = 'fir-origine'
  const FIGLIO_ID = 'fir-figlio'
  const NUMERO_ORIGINE = 'BCDFGH00070ZH'
  const NUMERO_FIGLIO = 'BCDFGH00071ZH'
  const CF_TENANT = '01234567897'
  const CF_NUOVO = '01234567890'
  const NUOVO_ID = 'tr-nuovo'

  const parte = (partitaIva: string): ParteFIR => ({
    ragioneSociale: 'Ditta',
    partitaIva,
    registroId: `reg-${partitaIva}`,
  })

  function creaFir(id: string, quantita: number, legato: string | null): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita, unitaMisura: 'kg' as never },
      produttore: parte('33333333335'),
      trasportatore: parte(CF_TENANT),
      destinatario: parte('22222222226'),
    })
    Object.assign(fir, { _id: id })
    if (legato) {
      fir.emetti(`FIR-${id}`, { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
      fir.markRENTRISynced(legato)
    }
    return fir
  }

  const anagrafica = {
    id: NUOVO_ID,
    ragioneSociale: 'Trasporti Verdi Srl',
    partitaIVA: { getValue: () => CF_NUOVO },
    codiceFiscale: undefined,
    numeroIscrizione: 'MI/7490',
  }

  interface Opzioni {
    origine?: FIR
    azioni?: string[]
    cfTenant?: string | null
    moduli?: string[]
    scorta?: boolean
    esitoPost?: Record<string, unknown>
    /** `dati_trasbordi_parziali` del dettaglio dell'ente (default: segue lo storico). */
    trasbordiEnte?: unknown[]
    creaFallisce?: boolean
    emettiFallisce?: boolean
    syncFallisce?: boolean
    firma?: unknown
    figliEsistenti?: { firId: string; quantita: number; numero: string | null; creato: number }[]
    /** Quantita' del figlio creato dal mock (default 400). */
    quantitaFiglio?: number
  }

  function ambiente(o: Opzioni = {}) {
    const origine = o.origine ?? creaFir(ORIGINE_ID, 1000, NUMERO_ORIGINE)
    const figlio = creaFir(FIGLIO_ID, o.quantitaFiglio ?? 400, null)
    const fir = new Map<string, FIR>([
      [ORIGINE_ID, origine],
      [FIGLIO_ID, figlio],
    ])
    const eventi = new EventiFirRentriInMemoria()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const trasbordi = new TrasbordoParzialeInMemoria()
    for (const f of o.figliEsistenti ?? []) {
      trasbordi.legami.set(f.firId, {
        tenantId: TENANT,
        origineFirId: ORIGINE_ID,
        origineNumero: NUMERO_ORIGINE,
        causale: 'Guasto',
      })
      trasbordi.figli.set(f.firId, {
        firId: f.firId,
        numeroProgressivo: null,
        numeroFirRentri: f.numero,
        statoFormularioRentri: null,
        quantita: f.quantita,
        unitaMisura: 'kg',
        causale: 'Guasto',
      })
    }
    const chiamate: string[] = []
    const firRepository = {
      findById: jest.fn(async (id: string) => fir.get(id) ?? null),
      save: jest.fn(async () => undefined),
    }
    const getAzioni = {
      execute: jest
        .fn()
        .mockResolvedValueOnce({
          azioni: (o.azioni ?? ['TrasbordoParziale']).map(operazione => ({ operazione })),
        })
        .mockResolvedValue({
          azioni: [{ operazione: 'AcquisizioneFirmaTrasbordoParziale' }, { operazione: 'Reset' }],
        }),
    }
    const completa = {
      execute: jest
        .fn()
        .mockResolvedValue(
          o.firma ?? { esito: 'COMPLETATA', statoFormulario: 'InserimentoAccettazione' }
        ),
    }
    function trasbordiDaStorico() {
      return eventi.righe
        .filter(r => r.operazione === 'TrasbordoParziale' && r.esito === 'ACCETTATA')
        .map(r => ({
          ...(r.payload as object),
          dati_firma: completa.execute.mock.calls.length > 0 ? { data_firma: '2026-11-28' } : null,
        }))
    }
    const client = {
      inviaTrasbordoParziale: jest.fn(async (..._a: unknown[]) => {
        chiamate.push('POST')
        return o.esitoPost ?? { errore: false, validazione: [], transazioneId: 'tr-tp-1' }
      }),
      leggiStato: jest
        .fn()
        .mockResolvedValue({ versione: 3, stato_formulario: 'FirmaTrasbordoParziale' }),
      leggiFormulario: jest.fn().mockImplementation(async () => ({
        stato_formulario: 'FirmaTrasbordoParziale',
        dati_trasbordi_parziali: o.trasbordiEnte ?? trasbordiDaStorico(),
      })),
      leggiStatoTransazione: jest.fn().mockResolvedValue({ stato: 'NON_TROVATA' }),
    }
    const creaFiglio = {
      execute: jest.fn(
        async (c: {
          trasbordoOrigine?: { origineFirId: string; origineNumero: string; causale: string }
        }) => {
          chiamate.push('CREA')
          if (o.creaFallisce) return Result.fail<FIR>('anagrafica mancante', 'ANAGRAFICA_MANCANTE')
          // Come il repository vero: il legame nasce CON la creazione (stessa transaction), non dopo.
          if (c.trasbordoOrigine) {
            trasbordi.legami.set(FIGLIO_ID, { tenantId: TENANT, ...c.trasbordoOrigine })
          }
          return Result.ok<FIR>(figlio)
        }
      ),
    }
    const emettiFiglio = {
      execute: jest.fn(async (..._a: unknown[]) => {
        chiamate.push('EMETTI')
        expect(trasbordi.legami.has(FIGLIO_ID)).toBe(true)
        if (o.emettiFallisce) {
          return Result.fail<FIR>('Scorta vidimata esaurita', 'SCORTA_RENTRI_VUOTA')
        }
        figlio.emetti('FIR-FIGLIO-1', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
        return Result.ok<FIR>(figlio)
      }),
    }
    const sync = {
      execute: jest.fn(async (..._a: unknown[]) => {
        chiamate.push('SYNC')
        if (o.syncFallisce)
          return { success: false, error: 'RENTRI non raggiungibile', attempts: 1 }
        figlio.markRENTRISynced(NUMERO_FIGLIO)
        return { success: true, protocolNumber: NUMERO_FIGLIO, attempts: 1 }
      }),
    }
    const sorgente = {
      perTenant: jest.fn(async () =>
        o.scorta === false ? null : { numIscrSito: 'OP1234ABC000001-AB0001' }
      ),
    }
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({
          codiceFiscale: o.cfTenant === undefined ? CF_TENANT : o.cfTenant,
        }),
      },
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(o.moduli ?? ['fir', 'rentri']) }
    const trasportatori = { findById: jest.fn().mockResolvedValue(anagrafica) }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const useCase = new TrasbordoParzialeRentriUseCase(
      firRepository as any,
      getAzioni as any,
      client as any,
      completa as any,
      eventi,
      logger,
      sessioni,
      moduli as any,
      prisma as any,
      trasportatori as any,
      trasbordi,
      creaFiglio as any,
      emettiFiglio as any,
      sync as any,
      sorgente as any
    )
    return {
      useCase,
      origine,
      figlio,
      eventi,
      sessioni,
      trasbordi,
      firRepository,
      getAzioni,
      client,
      completa,
      creaFiglio,
      emettiFiglio,
      sync,
      sorgente,
      trasportatori,
      chiamate,
      logger,
    }
  }

  const comando = (extra: Record<string, unknown> = {}) => ({
    firId: ORIGINE_ID,
    tenantId: TENANT,
    trasportatoreId: NUOVO_ID,
    quantitaTrasbordata: 400,
    causale: '  Guasto al mezzo  ',
    utenteId: 'u1',
    firmatario: 'mario@azienda.it',
    ...extra,
  })

  async function nessunaScrittura(a: ReturnType<typeof ambiente>) {
    expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    expect(a.emettiFiglio.execute).not.toHaveBeenCalled()
    expect(a.sync.execute).not.toHaveBeenCalled()
    expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    expect(a.completa.execute).not.toHaveBeenCalled()
    expect(await a.eventi.elenca(TENANT, ORIGINE_ID)).toHaveLength(0)
    expect(a.trasbordi.legami.size).toBe(0)
  }

  async function esiti(a: ReturnType<typeof ambiente>) {
    return (await a.eventi.elenca(TENANT, ORIGINE_ID))
      .filter(e => e.operazione === 'TrasbordoParziale')
      .map(e => e.esito)
      .reverse()
  }

  describe('percorso riuscito', () => {
    it('ordine: /azioni -> figlio creato -> emesso -> trasmesso -> POST sull origine; poi la firma', async () => {
      const a = ambiente()

      const esito = await a.useCase.invia(comando())

      expect(a.chiamate).toEqual(['CREA', 'EMETTI', 'SYNC', 'POST'])
      expect(a.getAzioni.execute.mock.invocationCallOrder[0]).toBeLessThan(
        a.creaFiglio.execute.mock.invocationCallOrder[0]
      )
      expect(esito.operazione).toBe('TrasbordoParziale')
      expect(esito.figlio).toEqual({ firId: FIGLIO_ID, numeroFir: NUMERO_FIGLIO })
      expect(esito.statoFormulario).toBe('FirmaTrasbordoParziale')
      expect(a.completa.execute).toHaveBeenCalledTimes(1)
      expect(a.completa.execute).toHaveBeenCalledWith(
        expect.objectContaining({ firId: ORIGINE_ID, tipoOperazione: 'TRASBORDO_PARZIALE' })
      )
      expect(esito.firma).toMatchObject({ esito: 'COMPLETATA' })
    })

    it('il corpo del POST: numero del figlio, trasportatore, quantita residua e causale ripulita', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())

      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledWith(TENANT, NUMERO_ORIGINE, {
        numero_fir: NUMERO_FIGLIO,
        trasportatore: {
          denominazione: 'Trasporti Verdi Srl',
          codice_fiscale: CF_NUOVO,
          numero_iscrizione_albo: 'MI/007490',
        },
        quantita_residua: { valore: 600, unita_misura: 'kg' },
        causale: 'Guasto al mezzo',
      })
    })

    it('il figlio nasce dal rifiuto dell origine, con la quantita trasbordata e il trasportatore scelto', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())

      const cmd = a.creaFiglio.execute.mock.calls[0][0] as any
      expect(cmd.rifiuto).toMatchObject({ cerCode: '150101', quantita: 400 })
      expect(cmd.trasportatoreId).toBe(NUOVO_ID)
      expect(cmd.produttoreId).toBe('p')
      expect(cmd.destinatarioId).toBe('d')
      expect(cmd.tenantId).toBe(TENANT)
    })

    it('il legame figlio -> origine e scritto PRIMA dell emissione (il figlio e riconoscibile anche se tutto il resto salta)', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())

      expect(await a.trasbordi.leggiOrigine(TENANT, FIGLIO_ID)).toEqual({
        origineFirId: ORIGINE_ID,
        origineNumero: NUMERO_ORIGINE,
        causale: 'Guasto al mezzo',
      })
    })

    it('storico: INVIATA prima del POST, poi ACCETTATA con il numero del figlio nel payload', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())

      expect(await esiti(a)).toEqual(['INVIATA', 'ACCETTATA'])
      const accettata = (await a.eventi.elenca(TENANT, ORIGINE_ID)).find(
        e => e.operazione === 'TrasbordoParziale' && e.esito === 'ACCETTATA'
      )
      expect(accettata?.payload).toMatchObject({ numero_fir: NUMERO_FIGLIO })
      expect(accettata?.statoFormularioDopo).toBe('FirmaTrasbordoParziale')
    })

    it('la prenotazione dell invio si rilascia sempre', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())
      expect(await a.sessioni.trovaAperta(TENANT, ORIGINE_ID)).toBeNull()
      expect(
        a.sessioni.righe.some(r => r.tipoOperazione === tipoPrenotazioneInvioTrasbordoParziale())
      ).toBe(true)
    })

    it('con un figlio gia dichiarato la quantita residua scala: 1000 - 400 - 100 = 500', async () => {
      const a = ambiente({
        quantitaFiglio: 100,
        figliEsistenti: [
          { firId: 'fir-vecchio', quantita: 400, numero: 'BCDFGH00060ZH', creato: 1 },
        ],
        trasbordiEnte: [
          { numero_fir: 'BCDFGH00060ZH', quantita_residua: { valore: 600, unita_misura: 'kg' } },
        ],
      })
      await a.useCase.invia(comando({ quantitaTrasbordata: 100 }))

      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledWith(
        TENANT,
        NUMERO_ORIGINE,
        expect.objectContaining({ quantita_residua: { valore: 500, unita_misura: 'kg' } })
      )
    })
  })

  describe('precondizioni locali: nessuna rete, nessun figlio, nessuna riga', () => {
    it('modulo RENTRI non attivo', async () => {
      const a = ambiente({ moduli: ['fir'] })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'MODULO_NON_ATTIVO' },
      })
      await nessunaScrittura(a)
    })

    it('FIR d origine non legato a RENTRI', async () => {
      const a = ambiente({ origine: creaFir(ORIGINE_ID, 1000, null) })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'FIR_NON_LEGATO_RENTRI' },
      })
      await nessunaScrittura(a)
    })

    it('il CF dell azienda non e fra i trasportatori del FIR', async () => {
      const a = ambiente({ cfTenant: '99999999999' })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_SOGGETTO_NON_NEL_FIR' },
      })
      await nessunaScrittura(a)
    })

    it('trasportatore non trovato in anagrafica', async () => {
      const a = ambiente()
      a.trasportatori.findById.mockResolvedValue(null)
      await expect(a.useCase.invia(comando())).rejects.toThrow(/Trasportatore/)
      await nessunaScrittura(a)
    })

    it.each([
      ['zero', 0],
      ['negativa', -5],
      ['uguale a quella del FIR (non resterebbe nulla)', 1000],
      ['maggiore di quella del FIR', 1500],
      ['con piu di due decimali', 10.123],
      ['non numerica', Number.NaN],
    ])('quantita trasbordata %s: rifiutata', async (_nome, quantitaTrasbordata) => {
      const a = ambiente()
      await expect(a.useCase.invia(comando({ quantitaTrasbordata }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_NON_VALIDO' },
      })
      await nessunaScrittura(a)
    })

    it('la quantita trasbordata non puo superare quanto resta dopo i trasbordi precedenti', async () => {
      const a = ambiente({
        figliEsistenti: [
          { firId: 'fir-vecchio', quantita: 800, numero: 'BCDFGH00060ZH', creato: 1 },
        ],
        trasbordiEnte: [{ numero_fir: 'BCDFGH00060ZH' }],
      })
      await expect(a.useCase.invia(comando({ quantitaTrasbordata: 200 }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_NON_VALIDO' },
      })
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    })

    it.each(['', '   ', 'x'.repeat(1001)])('causale non valida (%#)', async causale => {
      const a = ambiente()
      await expect(a.useCase.invia(comando({ causale }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_NON_VALIDO' },
      })
      await nessunaScrittura(a)
    })

    it.each([
      ['produttore', { produttoreId: '' }],
      ['destinatario', { destinatarioId: '' }],
    ])(
      'origine senza riferimento al registro del %s: errore in italiano prima della prenotazione e di /azioni',
      async (parteMancante, buchi) => {
        const origine = creaFir(ORIGINE_ID, 1000, NUMERO_ORIGINE)
        Object.assign(origine, {
          _produttoreId: (buchi as { produttoreId?: string }).produttoreId ?? 'p',
          _destinatarioId: (buchi as { destinatarioId?: string }).destinatarioId ?? 'd',
        })
        const a = ambiente({ origine })
        const errore = await a.useCase.invia(comando()).catch((e: unknown) => e)
        expect(errore).toMatchObject({
          metadata: { rule: 'TRASBORDO_PARZIALE_PARTE_SENZA_REGISTRO' },
        })
        expect((errore as Error).message).toContain(parteMancante)
        expect((errore as Error).message).toContain('anagrafica')
        // L'azione vera: il dettaglio del FIR collega la parte, senza ricreare nulla.
        expect((errore as Error).message).toContain("«Collega all'anagrafica»")
        expect(a.getAzioni.execute).not.toHaveBeenCalled()
        await nessunaScrittura(a)
      }
    )

    it('senza scorta vidimata (MANUALE o senza certificato) il figlio non nasce', async () => {
      const a = ambiente({ scorta: false })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO' },
      })
      await nessunaScrittura(a)
    })
  })

  describe('l origine non si tocca se il figlio non nasce', () => {
    it('/azioni non propone il trasbordo parziale: 409 e nessun figlio', async () => {
      const a = ambiente({ azioni: ['Annotazione'] })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'OPERAZIONE_NON_DISPONIBILE' },
      })
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('/azioni propone la firma di un trasbordo: ce n e gia uno da firmare, nessun figlio', async () => {
      const a = ambiente({ azioni: ['AcquisizioneFirmaTrasbordoParziale'] })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_DA_FIRMARE' },
      })
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    })

    it('la creazione del figlio fallisce: nessuna emissione, nessun POST sull origine', async () => {
      const a = ambiente({ creaFallisce: true })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_CREATO' },
      })
      expect(a.emettiFiglio.execute).not.toHaveBeenCalled()
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      expect(await esiti(a)).toEqual([])
    })

    it('il legame viaggia dentro il comando di creazione (stessa transaction): origine, numero e causale', async () => {
      const a = ambiente()
      await a.useCase.invia(comando())
      const cmd = a.creaFiglio.execute.mock.calls[0][0] as any
      expect(cmd.trasbordoOrigine).toEqual({
        origineFirId: ORIGINE_ID,
        origineNumero: NUMERO_ORIGINE,
        causale: 'Guasto al mezzo',
      })
    })

    it('scorta esaurita all emissione: 409, il figlio resta legato in bozza, nessun POST', async () => {
      const a = ambiente({ emettiFallisce: true })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO' },
      })
      expect(a.sync.execute).not.toHaveBeenCalled()
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      expect(await a.trasbordi.leggiOrigine(TENANT, FIGLIO_ID)).not.toBeNull()
    })

    it('trasmissione del figlio non riuscita: 409, nessun POST sull origine', async () => {
      const a = ambiente({ syncFallisce: true })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO' },
      })
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })
  })

  describe('figli annullati e trasmissione non possibile', () => {
    it('un figlio ANNULLATO non blocca un nuovo trasbordo e non entra nel residuo', async () => {
      const a = ambiente({
        quantitaFiglio: 100,
        figliEsistenti: [{ firId: 'fir-annullato', quantita: 300, numero: null, creato: 1 }],
      })
      a.trasbordi.annullati.add('fir-annullato')

      await a.useCase.invia(comando({ quantitaTrasbordata: 100 }))

      // 1000 - 100 (l'annullato non conta): 900, non 600.
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledWith(
        TENANT,
        NUMERO_ORIGINE,
        expect.objectContaining({ quantita_residua: { valore: 900, unita_misura: 'kg' } })
      )
    })

    it('un figlio annullato DOPO la dichiarazione presso l ente resta nel residuo (numero fra i dichiarati dell ente)', async () => {
      const a = ambiente({
        quantitaFiglio: 100,
        figliEsistenti: [
          { firId: 'fir-annullato', quantita: 300, numero: 'BCDFGH00050ZH', creato: 1 },
        ],
        trasbordiEnte: [{ numero_fir: 'BCDFGH00050ZH', dati_firma: { data_firma: '2026-11-28' } }],
      })
      a.trasbordi.annullati.add('fir-annullato')

      await a.useCase.invia(comando({ quantitaTrasbordata: 100 }))

      // 1000 - 300 (annullato ma dichiarato) - 100: 600, non 900.
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledWith(
        TENANT,
        NUMERO_ORIGINE,
        expect.objectContaining({ quantita_residua: { valore: 600, unita_misura: 'kg' } })
      )
    })

    it('un annullato dichiarato conta anche nella validazione della quantita (900 dichiarati: 400 non ci stanno)', async () => {
      const a = ambiente({
        figliEsistenti: [
          { firId: 'fir-annullato', quantita: 900, numero: 'BCDFGH00050ZH', creato: 1 },
        ],
        trasbordiEnte: [{ numero_fir: 'BCDFGH00050ZH', dati_firma: { data_firma: '2026-11-28' } }],
      })
      a.trasbordi.annullati.add('fir-annullato')
      await expect(a.useCase.invia(comando({ quantitaTrasbordata: 400 }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_NON_VALIDO' },
      })
    })

    it('riprendi su un figlio ANNULLATO: 409 esplicito, nessuna chiamata all ente', async () => {
      const a = ambiente({
        figliEsistenti: [{ firId: FIGLIO_ID, quantita: 400, numero: null, creato: 1 }],
      })
      a.trasbordi.annullati.add(FIGLIO_ID)
      const errore = await a.useCase
        .riprendi({
          firId: ORIGINE_ID,
          figlioFirId: FIGLIO_ID,
          tenantId: TENANT,
          firmatario: 'Mario Rossi',
        } as never)
        .catch(e => e)
      expect(errore.metadata.rule).toBe('TRASBORDO_PARZIALE_FIGLIO_ANNULLATO')
      expect(a.sync.execute).not.toHaveBeenCalled()
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('la quantita trasbordata si valida sui soli figli vivi (un annullato da 900 non la limita)', async () => {
      const a = ambiente({
        figliEsistenti: [{ firId: 'fir-annullato', quantita: 900, numero: null, creato: 1 }],
      })
      a.trasbordi.annullati.add('fir-annullato')
      await expect(a.useCase.invia(comando({ quantitaTrasbordata: 400 }))).resolves.toBeDefined()
    })

    it('un figlio VIVO senza numero (non annullato) blocca ancora: si riprende quello', async () => {
      const a = ambiente({
        figliEsistenti: [{ firId: 'fir-vivo', quantita: 100, numero: null, creato: 1 }],
        trasbordiEnte: [],
      })
      await expect(a.useCase.invia(comando({ quantitaTrasbordata: 50 }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO' },
      })
    })

    it('CANNOT_SYNC_FIR (proposta IBRIDA da confermare, trasmissione ferma): 409 leggibile, mai un 400 tecnico, nessun POST', async () => {
      const a = ambiente()
      a.sync.execute.mockRejectedValueOnce(
        DomainException.businessRuleViolation('CANNOT_SYNC_FIR', 'in attesa di conferma del legame')
      )
      const errore = await a.useCase.invia(comando()).catch(e => e)
      expect(errore.metadata.rule).toBe('TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO')
      expect(errore.metadata.details).toContain('in attesa di conferma del legame')
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('un altro errore della trasmissione non viene mascherato', async () => {
      const a = ambiente()
      a.sync.execute.mockRejectedValueOnce(new Error('db giu'))
      await expect(a.useCase.invia(comando())).rejects.toThrow('db giu')
    })
  })

  describe('prenotazione', () => {
    it('dura piu di una sola fase con l ente (copre tutto il flusso) e i figli si leggono dopo averla presa', async () => {
      const a = ambiente()
      const prenota = jest.spyOn(a.sessioni, 'prenota')
      const elenca = jest.spyOn(a.trasbordi, 'elencaFigli')

      await a.useCase.invia(comando())

      const scadenza = (prenota.mock.calls[0][0] as { scadenza: Date }).scadenza.getTime()
      expect(scadenza - Date.now()).toBeGreaterThan(2 * DURATA_MASSIMA_FASE_ENTE_MS)
      expect(prenota.mock.invocationCallOrder[0]).toBeLessThan(elenca.mock.invocationCallOrder[0])
    })
  })

  describe('esito della dichiarazione sull origine', () => {
    it("l'ente rifiuta (4xx): RIFIUTATA, figlio resta legato, avviso «trasbordo non dichiarato», nessuna firma", async () => {
      const a = ambiente()
      a.client.inviaTrasbordoParziale.mockRejectedValueOnce(
        new RentriApiError(400, 'Dati non validi', 'quantita', false)
      )

      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' },
      })

      expect(await esiti(a)).toEqual(['INVIATA', 'RIFIUTATA'])
      expect(await a.trasbordi.leggiOrigine(TENANT, FIGLIO_ID)).not.toBeNull()
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it("l'ente risponde con errore di validazione nell'esito: stessa cosa", async () => {
      const a = ambiente({
        esitoPost: { errore: true, validazione: [{ x: 1 }], transazioneId: 't' },
      })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' },
      })
      expect(await esiti(a)).toEqual(['INVIATA', 'RIFIUTATA'])
    })

    it('esito incerto: INCERTA, 409 dedicato, niente reinvio automatico, nessuna firma', async () => {
      const a = ambiente()
      a.client.inviaTrasbordoParziale.mockRejectedValueOnce(
        new TrasmissioneRentriIncertaError('NESSUNA_RISPOSTA', undefined, 'trasbordo parziale')
      )

      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_ESITO_INCERTO' },
      })

      expect(await esiti(a)).toEqual(['INVIATA', 'INCERTA'])
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it('firma non riuscita DOPO l accettazione: il trasbordo resta, esito DA_COMPLETARE', async () => {
      const a = ambiente()
      a.completa.execute.mockRejectedValueOnce(new Error('telefono spento'))

      const esito = await a.useCase.invia(comando())

      expect(esito.firma).toMatchObject({ esito: 'DA_COMPLETARE' })
      expect(await esiti(a)).toEqual(['INVIATA', 'ACCETTATA'])
    })
  })

  describe('serializzazione e figli rimasti a meta', () => {
    it('un altro invio in corso sullo stesso FIR: 409 SESSIONE_FIRMA_IN_CORSO, niente figlio', async () => {
      const a = ambiente()
      await a.sessioni.prenota({
        tenantId: TENANT,
        firId: ORIGINE_ID,
        tipoOperazione: tipoPrenotazioneInvioTrasbordoParziale(),
        scadenza: new Date(Date.now() + 60_000),
        utenteId: 'u2',
      })
      await expect(a.useCase.invia(comando())).rejects.toMatchObject({
        metadata: { rule: 'SESSIONE_FIRMA_IN_CORSO' },
      })
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    })

    it('un figlio non ancora dichiarato sull origine blocca un nuovo trasbordo (si riprende quello)', async () => {
      const a = ambiente({
        figliEsistenti: [
          { firId: 'fir-vecchio', quantita: 400, numero: 'BCDFGH00060ZH', creato: 1 },
        ],
        trasbordiEnte: [],
      })
      await expect(a.useCase.invia(comando({ quantitaTrasbordata: 100 }))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO' },
      })
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    })
  })

  describe('riprendi: porta avanti un figlio rimasto a meta', () => {
    function conFiglioLegato(o: Opzioni = {}) {
      const a = ambiente({ ...o, figliEsistenti: [] })
      a.trasbordi.legami.set(FIGLIO_ID, {
        tenantId: TENANT,
        origineFirId: ORIGINE_ID,
        origineNumero: NUMERO_ORIGINE,
        causale: 'Guasto al mezzo',
      })
      a.trasbordi.figli.set(FIGLIO_ID, {
        firId: FIGLIO_ID,
        numeroProgressivo: null,
        numeroFirRentri: null,
        statoFormularioRentri: null,
        quantita: 400,
        unitaMisura: 'kg',
        causale: 'Guasto al mezzo',
      })
      return a
    }
    const cmd = () => ({
      firId: ORIGINE_ID,
      tenantId: TENANT,
      figlioFirId: FIGLIO_ID,
      utenteId: 'u1',
      firmatario: 'mario@azienda.it',
    })

    it('figlio ancora in bozza (scorta ricaricata): emette, trasmette e dichiara', async () => {
      const a = conFiglioLegato()
      const esito = await a.useCase.riprendi(cmd())
      expect(a.chiamate).toEqual(['EMETTI', 'SYNC', 'POST'])
      expect(esito.figlio.numeroFir).toBe(NUMERO_FIGLIO)
    })

    it('figlio gia emesso e trasmesso: solo la dichiarazione sull origine', async () => {
      const a = conFiglioLegato()
      a.figlio.emetti('FIR-F', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
      a.figlio.markRENTRISynced(NUMERO_FIGLIO)
      await a.useCase.riprendi(cmd())
      expect(a.chiamate).toEqual(['POST'])
    })

    it('l ente mostra gia il trasbordo del figlio: nessun secondo POST, ACCETTATA riconciliata', async () => {
      const a = conFiglioLegato({
        trasbordiEnte: [
          {
            numero_fir: NUMERO_FIGLIO,
            quantita_residua: { valore: 600, unita_misura: 'kg' },
            dati_firma: null,
          },
        ],
      })
      a.figlio.emetti('FIR-F', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
      a.figlio.markRENTRISynced(NUMERO_FIGLIO)

      await a.useCase.riprendi(cmd())

      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      const accettata = (await a.eventi.elenca(TENANT, ORIGINE_ID)).find(
        e => e.esito === 'ACCETTATA'
      )
      expect(accettata?.dettaglioEnte).toMatch(/riconciliata/)
    })

    it('un invio precedente INCERTA ancora dentro la finestra: 409 IN_VERIFICA, nessun secondo POST', async () => {
      const a = conFiglioLegato()
      a.figlio.emetti('FIR-F', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
      a.figlio.markRENTRISynced(NUMERO_FIGLIO)
      await a.eventi.registra({
        tenantId: TENANT,
        firId: ORIGINE_ID,
        operazione: 'TrasbordoParziale',
        payload: { numero_fir: NUMERO_FIGLIO },
        transazioneId: null,
        esito: 'INCERTA',
        dettaglioEnte: 'timeout',
        statoFormularioDopo: null,
        utenteId: 'u1',
      })
      a.client.leggiFormulario.mockResolvedValue({
        stato_formulario: 'InserimentoAccettazione',
        dati_trasbordi_parziali: [],
      })

      await expect(a.useCase.riprendi(cmd())).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_IN_VERIFICA' },
      })
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    describe('dopo un invio senza esito si ripete solo con conferma', () => {
      async function conInvioPerso(
        o: Opzioni = {},
        opzioni: { eta?: number; transazioneId?: string } = {}
      ) {
        const a = conFiglioLegato({ trasbordiEnte: [], ...o })
        a.figlio.emetti('FIR-F', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
        a.figlio.markRENTRISynced(NUMERO_FIGLIO)
        const riga = await a.eventi.registra({
          tenantId: TENANT,
          firId: ORIGINE_ID,
          operazione: 'TrasbordoParziale',
          payload: { numero_fir: NUMERO_FIGLIO },
          transazioneId: opzioni.transazioneId ?? null,
          esito: 'INCERTA',
          dettaglioEnte: 'timeout',
          statoFormularioDopo: null,
          utenteId: 'u1',
        })
        riga.createdAt = new Date(Date.now() - (opzioni.eta ?? 3600_000))
        a.getAzioni.execute.mockReset()
        a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'TrasbordoParziale' }] })
        return { ...a, riga }
      }
      const domanda = async (
        a: ReturnType<typeof ambiente>,
        extra: Record<string, unknown> = {}
      ) => {
        const errore = await a.useCase.riprendi({ ...cmd(), ...extra }).then(
          () => {
            throw new Error('attesa la domanda di conferma')
          },
          (e: { metadata: Record<string, any> }) => e
        )
        expect(errore.metadata?.rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
        return errore
      }

      it('assente oltre la finestra: domanda senza POST; confermata, un POST con la traccia', async () => {
        const a = await conInvioPerso()
        const errore = await domanda(a)
        expect(errore.metadata.conferma.tentativo).toBe(a.riga.id)
        expect(errore.metadata.details).toContain(NUMERO_FIGLIO)
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
        expect(await esiti(a)).toEqual(['INCERTA'])

        await a.useCase.riprendi({ ...cmd(), reinvioConfermato: errore.metadata.conferma })

        expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
        expect(await esiti(a)).toEqual(['INCERTA', 'INVIATA', 'ACCETTATA'])
        expect(a.eventi.righe[1].dettaglioEnte).toContain(a.riga.id)
        expect(a.creaFiglio.execute).not.toHaveBeenCalled()
      })

      it('stato della transazione illeggibile per sempre (403): «Riprova» chiede', async () => {
        const a = await conInvioPerso({}, { transazioneId: 'tr-403' })
        a.client.leggiStatoTransazione.mockRejectedValue(
          new RentriApiError(403, 'Forbidden', undefined, false)
        )
        await domanda(a)
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      })

      it('voci dell ente illeggibili: la domanda lo dice e non afferma che non mostra nulla', async () => {
        const a = await conInvioPerso({ trasbordiEnte: [{ altro: 1 }] })
        const errore = await domanda(a)
        expect(errore.metadata.details).toContain('non riesce a leggere')
        expect(errore.metadata.details).not.toContain('non mostra nessun')
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      })

      it('confermato e poi rifiutato con certezza: il tentativo vecchio resta aperto e si chiede ancora', async () => {
        const a = await conInvioPerso()
        const { conferma } = (await domanda(a)).metadata
        a.client.inviaTrasbordoParziale.mockRejectedValueOnce(
          new RentriApiError(429, 'Troppe richieste', undefined, true)
        )
        await expect(
          a.useCase.riprendi({ ...cmd(), reinvioConfermato: conferma })
        ).rejects.toMatchObject({ metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' } })
        expect((await domanda(a)).metadata.conferma.tentativo).toBe(conferma.tentativo)
        expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
      })

      it('una riga scritta mentre si legge l ente: la riconciliazione non la sovrascrive', async () => {
        const a = await conInvioPerso({ trasbordiEnte: [{ numero_fir: NUMERO_FIGLIO }] })
        const vero = a.client.leggiFormulario.getMockImplementation() as (
          ...x: unknown[]
        ) => Promise<unknown>
        let letture = 0
        a.client.leggiFormulario.mockImplementation(async (...x: unknown[]) => {
          if (++letture === 2) {
            await a.eventi.registra({
              tenantId: TENANT,
              firId: ORIGINE_ID,
              operazione: 'TrasbordoParziale',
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
        await expect(a.useCase.riprendi(cmd())).rejects.toMatchObject({
          metadata: expect.objectContaining({ rule: 'TRASBORDO_PARZIALE_IN_VERIFICA' }),
        })
        expect(a.eventi.righe[a.eventi.righe.length - 1].dettaglioEnte).toBe('altro processo')
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      })

      it('conferma superata: si chiede di nuovo', async () => {
        const a = await conInvioPerso()
        const prima = (await domanda(a)).metadata.conferma
        a.client.leggiFormulario.mockResolvedValue({
          dati_trasbordi_parziali: [{ numero_fir: 'ALTRO', dati_firma: null }],
        })
        const dopo = (await domanda(a, { reinvioConfermato: prima })).metadata.conferma
        expect(dopo.pressoEnte).not.toBe(prima.pressoEnte)
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      })

      it.each([
        ['meno di 24 ore', 'TRASBORDO_PARZIALE_IN_VERIFICA', 24 * 3600_000 - 60_000],
        ['oltre 24 ore', 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE', 24 * 3600_000 + 60_000],
      ])('transazione in elaborazione da %s: %s', async (_n, rule, eta) => {
        const a = await conInvioPerso({}, { eta, transazioneId: 'tr-x' })
        a.client.leggiStatoTransazione.mockResolvedValue({ stato: 'IN_ELABORAZIONE' })
        await expect(a.useCase.riprendi(cmd())).rejects.toMatchObject({ metadata: { rule } })
        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
      })

      it('in elaborazione e il tentativo sostituito: l attesa si calcola dalla sua data', async () => {
        const a = await conInvioPerso({}, { transazioneId: 'tr-vecchio' })
        a.riga.createdAt = new Date('2099-01-10T10:00:00.000Z')
        await a.eventi.registra({
          ...a.riga,
          transazioneId: 'tr-nuovo',
          dettaglioEnte: `nuovo invio confermato dopo il tentativo ${a.riga.id}. timeout`,
        })
        a.client.leggiStatoTransazione.mockImplementation(async (_t: string, id: string) =>
          id === 'tr-nuovo'
            ? { stato: 'COMPLETATA', esito: { errore: true, validazione: [] } }
            : { stato: 'IN_ELABORAZIONE' }
        )

        const errore = await a.useCase.riprendi(cmd()).catch(e => e)

        expect(errore.metadata.rule).toBe('TRASBORDO_PARZIALE_IN_VERIFICA')
        expect(errore.metadata.details).toContain('11/01/2099 11:00')
      })

      it('la transazione si conclude fra le due letture del dettaglio: riconciliato, zero POST', async () => {
        const a = await conInvioPerso({}, { transazioneId: 'tr-x' })
        let conclusa = false
        a.client.leggiStatoTransazione.mockImplementation(async () => {
          conclusa = true
          return { stato: 'COMPLETATA', esito: { errore: false, validazione: [] } }
        })
        a.client.leggiFormulario.mockImplementation(async () => ({
          dati_trasbordi_parziali: conclusa ? [{ numero_fir: NUMERO_FIGLIO }] : [],
        }))

        await a.useCase.riprendi(cmd())

        expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
        expect(await esiti(a)).toEqual(['INCERTA', 'ACCETTATA'])
      })

      it('transazione conclusa con errore: si invia senza domanda', async () => {
        const a = await conInvioPerso({}, { transazioneId: 'tr-x' })
        a.client.leggiStatoTransazione.mockResolvedValue({
          stato: 'COMPLETATA',
          esito: { errore: true, validazione: [] },
        })
        await a.useCase.riprendi(cmd())
        expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
        expect(await esiti(a)).toEqual(['INCERTA', 'RIFIUTATA', 'INVIATA', 'ACCETTATA'])
      })

      it('429 esaurito: RIFIUTATA, al tentativo dopo nessuna domanda', async () => {
        const a = conFiglioLegato({ trasbordiEnte: [] })
        a.getAzioni.execute.mockReset()
        a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'TrasbordoParziale' }] })
        a.client.inviaTrasbordoParziale.mockRejectedValueOnce(
          new RentriApiError(429, 'Troppe richieste', undefined, true)
        )
        await expect(a.useCase.riprendi(cmd())).rejects.toMatchObject({
          metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' },
        })
        await a.useCase.riprendi(cmd())
        expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(2)
      })
    })

    it('un invio altrui chiuso mentre si legge l ente non passa il compare-and-set: nessun secondo POST', async () => {
      const a = conFiglioLegato({ trasbordiEnte: [] })
      a.figlio.emetti('FIR-F', { firmatario: 'X', timestamp: new Date(), certificato: 'c' })
      a.figlio.markRENTRISynced(NUMERO_FIGLIO)
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'TrasbordoParziale' }] })
      const anagrafica = await a.trasportatori.findById()
      // L'altro processo scrive mentre questo costruisce il corpo, dopo aver letto il dettaglio.
      a.trasportatori.findById.mockImplementationOnce(async () => {
        await a.eventi.registra({
          tenantId: TENANT,
          firId: ORIGINE_ID,
          operazione: 'TrasbordoParziale',
          payload: { numero_fir: NUMERO_FIGLIO },
          transazioneId: null,
          esito: 'ACCETTATA',
          dettaglioEnte: null,
          statoFormularioDopo: null,
          utenteId: 'u2',
        })
        return anagrafica
      })

      await expect(a.useCase.riprendi(cmd())).rejects.toMatchObject({
        metadata: { rule: 'SESSIONE_FIRMA_IN_CORSO' },
      })
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('il figlio di un altro FIR d origine non si riprende da qui (404)', async () => {
      const a = ambiente()
      a.trasbordi.legami.set(FIGLIO_ID, {
        tenantId: TENANT,
        origineFirId: 'altro',
        origineNumero: 'X',
        causale: 'c',
      })
      await expect(a.useCase.riprendi(cmd())).rejects.toThrow(/non trovato|not found/i)
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('un FIR che non e figlio di nessun trasbordo non si riprende (404)', async () => {
      const a = ambiente()
      await expect(a.useCase.riprendi(cmd())).rejects.toThrow(/non trovato|not found/i)
    })
  })

  describe('nuovo trasbordo con la dichiarazione di un figlio annullato ancora incerta', () => {
    const VECCHIO = 'BCDFGH00050ZH'
    async function conAnnullatoIncerto(
      o: Opzioni = {},
      opzioni: { eta?: number; transazioneId?: string } = {}
    ) {
      const a = ambiente({
        figliEsistenti: [{ firId: 'fir-annullato', quantita: 300, numero: VECCHIO, creato: 1 }],
        ...o,
      })
      a.trasbordi.annullati.add('fir-annullato')
      const riga = await a.eventi.registra({
        tenantId: TENANT,
        firId: ORIGINE_ID,
        operazione: 'TrasbordoParziale',
        payload: { numero_fir: VECCHIO },
        transazioneId: opzioni.transazioneId ?? null,
        esito: 'INCERTA',
        dettaglioEnte: 'timeout',
        statoFormularioDopo: null,
        utenteId: 'u1',
      })
      riga.createdAt = new Date(Date.now() - (opzioni.eta ?? 3600_000))
      // La domanda arriva dopo /azioni: finche' nulla e' partito l'ente continua a proporre il trasbordo.
      a.getAzioni.execute
        .mockReset()
        .mockResolvedValue({ azioni: [{ operazione: 'TrasbordoParziale' }] })
      if (o.azioni) {
        a.getAzioni.execute.mockResolvedValue({
          azioni: o.azioni.map(operazione => ({ operazione })),
        })
      }
      return { ...a, riga }
    }
    const errore = (a: ReturnType<typeof ambiente>, extra: Record<string, unknown> = {}) =>
      a.useCase.invia(comando(extra)).then(
        () => {
          throw new Error('atteso un errore')
        },
        (e: { metadata: Record<string, any> }) => e.metadata
      )
    const nienteDiNuovo = (a: ReturnType<typeof ambiente>) => {
      expect(a.creaFiglio.execute).not.toHaveBeenCalled()
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    }

    it('l ente ha quel trasbordo: 409 GIA_REGISTRATO senza creare nulla, storico chiuso; poi si procede', async () => {
      const a = await conAnnullatoIncerto({ trasbordiEnte: [{ numero_fir: VECCHIO }] })
      const e = await errore(a)
      expect(e.rule).toBe('TRASBORDO_PARZIALE_GIA_REGISTRATO')
      expect(e.details).toContain(VECCHIO)
      expect(e.details).toMatch(/residua/)
      nienteDiNuovo(a)
      expect(await esiti(a)).toEqual(['INCERTA', 'ACCETTATA'])

      a.client.leggiFormulario.mockResolvedValue({
        stato_formulario: 'FirmaTrasbordoParziale',
        dati_trasbordi_parziali: [{ numero_fir: VECCHIO }],
      })
      await a.useCase.invia(comando({ quantitaTrasbordata: 100 }))
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
    })

    it('ACCETTATA piu vecchia dell invio aperto (reset dal portale): l invio si chiude lo stesso', async () => {
      const a = await conAnnullatoIncerto({ trasbordiEnte: [{ numero_fir: VECCHIO }] })
      a.eventi.righe.unshift({ ...a.riga, id: 'accettata-vecchia', esito: 'ACCETTATA' })

      expect((await errore(a)).rule).toBe('TRASBORDO_PARZIALE_GIA_REGISTRATO')
      expect(await esiti(a)).toEqual(['ACCETTATA', 'INCERTA', 'ACCETTATA'])

      await a.useCase.invia(comando({ quantitaTrasbordata: 100 }))
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
    })

    it('l invio incerto seguito da 200 eventi di altre operazioni si vede ancora: domanda', async () => {
      const a = await conAnnullatoIncerto()
      for (let i = 0; i < 200; i++) {
        await a.eventi.registra({ ...a.riga, operazione: 'DatiQuantita', esito: 'ACCETTATA' })
      }

      expect((await errore(a)).rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
      nienteDiNuovo(a)
    })

    it.each([
      ['senza transazione, entro la finestra', undefined, 60_000],
      ['transazione in elaborazione da meno di 24 ore', 'tr-x', 3600_000],
    ])('%s: IN_VERIFICA, nessun figlio', async (_n, transazioneId, eta) => {
      const a = await conAnnullatoIncerto({}, { transazioneId, eta })
      a.client.leggiStatoTransazione.mockResolvedValue({ stato: 'IN_ELABORAZIONE' })
      expect((await errore(a)).rule).toBe('TRASBORDO_PARZIALE_IN_VERIFICA')
      nienteDiNuovo(a)
    })

    it('oltre la finestra: domanda senza creare nulla; confermata, un figlio e un POST con la traccia; poi non richiede', async () => {
      const a = await conAnnullatoIncerto()
      const e = await errore(a)
      expect(e.rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
      expect(e.conferma.tentativo).toBe(a.riga.id)
      expect(e.details).toContain(VECCHIO)
      nienteDiNuovo(a)

      await a.useCase.invia(comando({ reinvioConfermato: e.conferma }))

      expect(a.creaFiglio.execute).toHaveBeenCalledTimes(1)
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
      expect(a.eventi.righe[1].dettaglioEnte).toContain(a.riga.id)

      // La conferma resta scritta nello storico: un trasbordo successivo non la richiede.
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'TrasbordoParziale' }] })
      a.trasbordi.figli.set(FIGLIO_ID, {
        firId: FIGLIO_ID,
        numeroProgressivo: null,
        numeroFirRentri: NUMERO_FIGLIO,
        statoFormularioRentri: null,
        quantita: 400,
        unitaMisura: 'kg',
        causale: 'Guasto',
      })
      await a.useCase.invia(comando({ quantitaTrasbordata: 100 })).catch(x => {
        expect(x.metadata.rule).not.toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
      })
    })

    it('la domanda arriva solo dopo i controlli su quantita e /azioni', async () => {
      const troppo = await conAnnullatoIncerto()
      expect((await errore(troppo, { quantitaTrasbordata: 999_999 })).rule).not.toBe(
        'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE'
      )
      nienteDiNuovo(troppo)

      const nonOfferta = await conAnnullatoIncerto({ azioni: ['Annotazione'] })
      expect((await errore(nonOfferta)).rule).toBe('OPERAZIONE_NON_DISPONIBILE')
      nienteDiNuovo(nonOfferta)
    })

    it('la stessa conferma ripetuta dopo un invio riuscito: 409, nessun altro figlio ne POST', async () => {
      const a = await conAnnullatoIncerto()
      const { conferma } = await errore(a)
      await a.useCase.invia(comando({ reinvioConfermato: conferma }))
      a.creaFiglio.execute.mockClear()
      a.client.inviaTrasbordoParziale.mockClear()

      const e = await errore(a, { reinvioConfermato: conferma })

      expect(e.rule).toBe('TRASBORDO_PARZIALE_IN_VERIFICA')
      expect(e.details).toContain('già stata usata')
      nienteDiNuovo(a)
    })

    it('un altro usa la conferma mentre si crea il figlio: nessun secondo POST', async () => {
      const a = await conAnnullatoIncerto()
      const { conferma } = await errore(a)
      const crea = a.creaFiglio.execute.getMockImplementation()!
      a.creaFiglio.execute.mockImplementationOnce(async c => {
        await a.eventi.registra({
          tenantId: TENANT,
          firId: ORIGINE_ID,
          operazione: 'TrasbordoParziale',
          payload: { numero_fir: 'BCDFGH00070ZH' },
          transazioneId: null,
          esito: 'INVIATA',
          dettaglioEnte: `nuovo invio confermato dopo il tentativo ${a.riga.id}. in invio`,
          statoFormularioDopo: null,
          utenteId: 'u2',
        })
        return crea(c)
      })

      const e = await errore(a, { reinvioConfermato: conferma })

      expect(e.rule).toBe('TRASBORDO_PARZIALE_IN_VERIFICA')
      expect(e.details).toContain('già stata usata')
      expect(e.details).toContain('annullare dal suo dettaglio')
      expect(a.client.inviaTrasbordoParziale).not.toHaveBeenCalled()
    })

    it('la conferma viene usata durante i controlli: nessun secondo figlio', async () => {
      const a = await conAnnullatoIncerto()
      const { conferma } = await errore(a)
      a.getAzioni.execute.mockImplementationOnce(async () => {
        await a.eventi.registra({
          tenantId: TENANT,
          firId: ORIGINE_ID,
          operazione: 'TrasbordoParziale',
          payload: { numero_fir: 'BCDFGH00070ZH' },
          transazioneId: null,
          esito: 'INVIATA',
          dettaglioEnte: `nuovo invio confermato dopo il tentativo ${a.riga.id}. in invio`,
          statoFormularioDopo: null,
          utenteId: 'u2',
        })
        return { azioni: [{ operazione: 'TrasbordoParziale' }] }
      })

      const e = await errore(a, { reinvioConfermato: conferma })

      expect(e.rule).toBe('TRASBORDO_PARZIALE_IN_VERIFICA')
      expect(e.details).toContain('già stata usata')
      nienteDiNuovo(a)
    })

    it('confermato e poi rifiutato con certezza: il vecchio tentativo resta aperto e si chiede ancora', async () => {
      const a = await conAnnullatoIncerto()
      const { conferma } = await errore(a)
      a.client.inviaTrasbordoParziale.mockRejectedValueOnce(
        new RentriApiError(429, 'Troppe richieste', undefined, true)
      )
      expect((await errore(a, { reinvioConfermato: conferma })).rule).toBe(
        'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO'
      )
      // Il figlio nuovo ora e' pendente ma annullato: si ripete un trasbordo.
      a.trasbordi.annullati.add(FIGLIO_ID)
      a.creaFiglio.execute.mockClear()
      a.client.inviaTrasbordoParziale.mockClear()
      expect((await errore(a)).rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
      nienteDiNuovo(a)
    })

    it('la transazione si e conclusa con errore: si procede senza domanda', async () => {
      const a = await conAnnullatoIncerto({}, { transazioneId: 'tr-x' })
      a.client.leggiStatoTransazione.mockResolvedValue({
        stato: 'COMPLETATA',
        esito: { errore: true, validazione: [] },
      })
      await a.useCase.invia(comando())
      expect(a.client.inviaTrasbordoParziale).toHaveBeenCalledTimes(1)
    })
  })

  describe('firma del trasbordo (trasportatore che lo ha dichiarato)', () => {
    it('firma solo se /azioni propone la firma E l ente mostra UN trasbordo non firmato che e il nostro', async () => {
      const a = ambiente()
      // la firma dentro l'invio non riesce: il trasbordo resta accettato e da firmare
      a.completa.execute.mockRejectedValueOnce(new Error('telefono spento'))
      await a.useCase.invia(comando())
      a.completa.execute.mockClear()
      a.getAzioni.execute.mockResolvedValue({
        azioni: [{ operazione: 'AcquisizioneFirmaTrasbordoParziale' }],
      })
      a.client.leggiFormulario.mockResolvedValue({
        stato_formulario: 'FirmaTrasbordoParziale',
        dati_trasbordi_parziali: [{ numero_fir: NUMERO_FIGLIO, dati_firma: null }],
      })

      await a.useCase.firma({ firId: ORIGINE_ID, tenantId: TENANT, utenteId: 'u1' })

      expect(a.completa.execute).toHaveBeenCalledWith(
        expect.objectContaining({ tipoOperazione: 'TRASBORDO_PARZIALE' })
      )
    })

    it('senza AcquisizioneFirmaTrasbordoParziale in /azioni: 409 e nessuna richiesta sul telefono', async () => {
      const a = ambiente()
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({ azioni: [{ operazione: 'Annotazione' }] })
      await expect(
        a.useCase.firma({ firId: ORIGINE_ID, tenantId: TENANT, utenteId: 'u1' })
      ).rejects.toMatchObject({ metadata: { rule: 'FIRMA_TRASBORDO_PARZIALE_NON_DISPONIBILE' } })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it('il trasbordo non firmato presso l ente non e il nostro: nessuna firma', async () => {
      const a = ambiente()
      a.completa.execute.mockRejectedValueOnce(new Error('telefono spento'))
      await a.useCase.invia(comando())
      a.completa.execute.mockClear()
      a.getAzioni.execute.mockResolvedValue({
        azioni: [{ operazione: 'AcquisizioneFirmaTrasbordoParziale' }],
      })
      a.client.leggiFormulario.mockResolvedValue({
        stato_formulario: 'FirmaTrasbordoParziale',
        dati_trasbordi_parziali: [{ numero_fir: 'BCDFGH00099ZH', dati_firma: null }],
      })

      await expect(
        a.useCase.firma({ firId: ORIGINE_ID, tenantId: TENANT, utenteId: 'u1' })
      ).rejects.toMatchObject({ metadata: { rule: 'TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO' } })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })

    it('nessun trasbordo nostro in sospeso nello storico: nessuna firma', async () => {
      const a = ambiente()
      a.getAzioni.execute.mockReset()
      a.getAzioni.execute.mockResolvedValue({
        azioni: [{ operazione: 'AcquisizioneFirmaTrasbordoParziale' }],
      })
      await expect(
        a.useCase.firma({ firId: ORIGINE_ID, tenantId: TENANT, utenteId: 'u1' })
      ).rejects.toMatchObject({ metadata: { rule: 'TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO' } })
      expect(a.completa.execute).not.toHaveBeenCalled()
    })
  })

  it('espone i tipi di operazione usati per la sessione e per la prenotazione', () => {
    expect(tipoOperazioneTrasbordoParziale()).toBe('TRASBORDO_PARZIALE')
    expect(tipoPrenotazioneInvioTrasbordoParziale()).toBe('TRASBORDO_PARZIALE_INVIO')
  })
})
