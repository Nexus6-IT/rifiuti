import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import { AggiornaCopieRentriUseCase } from './aggiorna-copie-rentri.use-case'
import { ConfermaCopiaRicevutaUseCase } from './conferma-copia-ricevuta.use-case'
import { CopieRentriInMemoria } from './copie-rentri.in-memoria'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { DestinatariSuccessiviInMemoria } from './destinatari-successivi.in-memoria'
import { LeggiCopieFirUseCase } from './leggi-copie-fir.use-case'

/** Unitari di aggiornamento, conferma e lettura delle copie ricevute (FIR in viaggio P10): ente simulato. */
describe('copie digitali ricevute (produttore, trasportatore, intermediario)', () => {
  const TENANT = 'tenant-1'
  const CF = '01234567890'
  const SITO = 'OP1234ABC000002-AB0002'
  const NUMERO = 'BCDFG000001BC'

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function fir(numero = NUMERO): FIR {
    const f = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
      destinatario: { ragioneSociale: 'Dest', partitaIva: CF },
    } as any)
    f.emetti('FIR-TEST-000001', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
    f.markRENTRISynced(numero)
    f.applyRentriStato('Accettato')
    return f
  }

  const item = (over: Record<string, unknown> = {}) => ({
    identificativo: 'copia-1',
    numero_fir: NUMERO,
    data_caricamento: '2026-12-01T10:00:00Z',
    produttore: { identificativo: CF, num_iscr_sito: null, data_conferma: null },
    trasportatori: [],
    intermediari: [],
    ...over,
  })

  function costruisci(firs: FIR[], elenco: (filtro: any) => any[]) {
    const firRepo = {
      findById: jest.fn(async (id: string) => firs.find(f => f.id === id) ?? null),
      findByRentriNumeroFir: jest.fn(
        async (_t: string, n: string) => firs.find(f => f.rentriNumeroFir === n) ?? null
      ),
    }
    const client = {
      elencaCopieDigitaliPerSoggetto: jest.fn(async (_cf: string, filtro: any) => ({
        risultati: elenco(filtro),
        paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 },
      })),
      confermaCopiaDigitale: jest.fn().mockResolvedValue(undefined),
    }
    const copie = new CopieRentriInMemoria()
    const prisma = {
      tenant: { findUnique: jest.fn().mockResolvedValue({ codiceFiscale: null, partitaIva: CF }) },
    }
    const aggiorna = new AggiornaCopieRentriUseCase(
      firRepo as any,
      client as any,
      copie,
      prisma as any,
      logger
    )
    const unita = { getPrincipale: jest.fn().mockResolvedValue({ numIscrSito: SITO }) }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
    const conferma = new ConfermaCopiaRicevutaUseCase(
      firRepo as any,
      client as any,
      copie,
      aggiorna,
      unita as any,
      moduli as any,
      logger
    )
    const leggi = new LeggiCopieFirUseCase(
      firRepo as any,
      copie,
      new RisolviDestinatarioCorrente(
        prisma as any,
        { leggiFormulario: jest.fn().mockRejectedValue(new Error('ente non letto')) },
        { listForTenant: jest.fn().mockResolvedValue([]) },
        new DestinatariSuccessiviInMemoria(),
        { warn: jest.fn() }
      )
    )
    return { aggiorna, conferma, leggi, client, copie, firRepo, moduli }
  }

  describe('AggiornaCopieRentriUseCase', () => {
    it('registra DA_CONFERMARE per ogni ruolo in cui l azienda compare, e non conferma nulla', async () => {
      const f = fir()
      const { aggiorna, copie, client } = costruisci([f], () => [
        item({
          trasportatori: [{ identificativo: CF, num_iscr_sito: SITO, data_conferma: null }],
        }),
      ])
      const esito = await aggiorna.execute(TENANT)
      expect(esito.daConfermare.map(c => c.ruolo).sort()).toEqual(['PRODUTTORE', 'TRASPORTATORE'])
      expect(copie.righe.every(r => r.stato === 'DA_CONFERMARE')).toBe(true)
      expect(client.confermaCopiaDigitale).not.toHaveBeenCalled()
      expect(client.elencaCopieDigitaliPerSoggetto).toHaveBeenCalledWith(
        CF,
        expect.objectContaining({ confermate: false }),
        TENANT
      )
    })

    it('un numero dell ente con separatori e minuscole aggancia il FIR locale (forma compatta)', async () => {
      const f = fir()
      const { aggiorna, copie, firRepo } = costruisci([f], () => [
        item({ numero_fir: 'bcdfg-000001 bc' }),
      ])
      const esito = await aggiorna.execute(TENANT)
      expect(firRepo.findByRentriNumeroFir).toHaveBeenCalledWith(TENANT, NUMERO)
      expect(esito.senzaFirLocale).toEqual([])
      expect(copie.righe).toHaveLength(1)
      expect(copie.righe[0]).toMatchObject({
        firId: f.id,
        numeroFir: NUMERO,
        stato: 'DA_CONFERMARE',
      })
    })

    it('le chiavi viste usano il numero compatto: la copia attesa non viene riletta se l ente la mostra con separatori', async () => {
      const f = fir()
      const chiamate: any[] = []
      const { aggiorna, copie } = costruisci([f], filtro => {
        chiamate.push(filtro)
        return filtro.confermate === false ? [item({ numero_fir: 'BCDFG-000001-BC' })] : []
      })
      await aggiorna.execute(TENANT)
      expect(copie.righe[0].stato).toBe('DA_CONFERMARE')
      // Dopo il giro l'attesa e' nota: nessuna lettura mirata per numero.
      expect(chiamate.filter(c => c.numeroFir)).toEqual([])
    })

    it('ignora i soggetti che non sono l azienda', async () => {
      const f = fir()
      const { aggiorna, copie } = costruisci([f], () => [
        item({ produttore: { identificativo: '99999999999', data_conferma: null } }),
      ])
      const esito = await aggiorna.execute(TENANT)
      expect(esito.daConfermare).toEqual([])
      expect(copie.righe).toHaveLength(0)
    })

    it('data_conferma dell ente: registrata CONFERMATA (presa visione data altrove)', async () => {
      const f = fir()
      const { aggiorna, copie } = costruisci([f], () => [
        item({ produttore: { identificativo: CF, data_conferma: '2026-12-02T08:00:00Z' } }),
      ])
      const esito = await aggiorna.execute(TENANT, { firId: f.id })
      expect(esito.daConfermare).toEqual([])
      expect(copie.righe[0]).toMatchObject({ stato: 'CONFERMATA' })
      expect(copie.righe[0].confermataIl?.toISOString()).toBe('2026-12-02T08:00:00.000Z')
    })

    it('con firId filtra per il numero del formulario e legge anche le gia confermate', async () => {
      const f = fir()
      const { aggiorna, client } = costruisci([f], () => [])
      await aggiorna.execute(TENANT, { firId: f.id })
      const filtro = client.elencaCopieDigitaliPerSoggetto.mock.calls[0][1]
      expect(filtro.numeroFir).toBe(NUMERO)
      expect(filtro.confermate).toBeUndefined()
    })

    it('una copia che era da confermare e sparisce dall elenco viene ricontrollata per numero FIR', async () => {
      const f = fir()
      let giro = 0
      const { aggiorna, copie } = costruisci([f], filtro => {
        if (filtro.confermate === false) return giro++ === 0 ? [item()] : []
        return [item({ produttore: { identificativo: CF, data_conferma: '2026-12-03T08:00:00Z' } })]
      })
      await aggiorna.execute(TENANT)
      expect(copie.righe[0].stato).toBe('DA_CONFERMARE')
      const esito = await aggiorna.execute(TENANT)
      expect(copie.righe[0].stato).toBe('CONFERMATA')
      expect(esito.confermateDallEnte).toBe(1)
      expect(esito.daConfermare).toEqual([])
    })

    it('copia di un formulario senza FIR locale: riferita, non registrata', async () => {
      const f = fir()
      const { aggiorna, copie } = costruisci([f], () => [item({ numero_fir: 'ZZZZ99999ZZ' })])
      const esito = await aggiorna.execute(TENANT)
      expect(esito.senzaFirLocale).toEqual([
        { numeroFir: 'ZZZZ99999ZZ', identificativoEnte: 'copia-1', ruolo: 'PRODUTTORE' },
      ])
      expect(copie.righe).toHaveLength(0)
    })

    it('interroga l ente solo col codice fiscale, mai con la partita IVA', async () => {
      const f = fir()
      const { aggiorna, client } = costruisci([f], () => [])
      ;(aggiorna as any).prisma.tenant.findUnique.mockResolvedValue({
        codiceFiscale: 'RSSMRA80A01F205X',
        partitaIva: CF,
      })
      await aggiorna.execute(TENANT)
      const interrogati = client.elencaCopieDigitaliPerSoggetto.mock.calls.map((c: any[]) => c[0])
      expect(new Set(interrogati)).toEqual(new Set(['RSSMRA80A01F205X']))
    })

    it('il rifiuto di una richiesta (400/403/404) non interrompe le altre: si segnala e si prosegue', async () => {
      const f = fir()
      let giro = 0
      const { aggiorna, client, copie } = costruisci([f], filtro => {
        if (filtro.confermate === false) return [item()]
        return []
      })
      // Dopo la prima lettura, i ricontrolli per numero FIR falliscono con 403.
      await aggiorna.execute(TENANT)
      client.elencaCopieDigitaliPerSoggetto.mockImplementation(async (_cf: string, filtro: any) => {
        giro++
        if (filtro.confermate === false) {
          return {
            risultati: [],
            paging: { page: 1, pageSize: 100, pageCount: 1, totalRecordCount: 0 },
          }
        }
        throw new RentriApiError(403, 'Forbidden', undefined, false)
      })
      const esito = await aggiorna.execute(TENANT)
      expect(giro).toBeGreaterThan(1)
      expect(esito.daConfermare).toHaveLength(1)
      expect(copie.righe[0].stato).toBe('DA_CONFERMARE')
    })

    it('5xx a tentativi esauriti, timeout o rete: il giro si ferma, nessuna chiamata in piu', async () => {
      const f = fir()
      for (const errore of [
        new RentriApiError(502, 'Bad Gateway', undefined, true),
        new Error('timeout of 30000ms exceeded'),
      ]) {
        const { aggiorna, client } = costruisci([f], () => [])
        client.elencaCopieDigitaliPerSoggetto.mockRejectedValue(errore)
        await expect(aggiorna.execute(TENANT)).rejects.toBe(errore)
        expect(client.elencaCopieDigitaliPerSoggetto).toHaveBeenCalledTimes(1)
      }
    })

    it('423 (ban) e 429: si ferma il giro dell azienda, senza insistere', async () => {
      const f = fir()
      const { aggiorna, client } = costruisci([f], () => [])
      client.elencaCopieDigitaliPerSoggetto.mockRejectedValue(
        new RentriApiError(423, 'Locked', undefined, true)
      )
      await expect(aggiorna.execute(TENANT)).rejects.toMatchObject({ status: 423 })
      expect(client.elencaCopieDigitaliPerSoggetto).toHaveBeenCalledTimes(1)
    })

    it('due voci trasportatore, una confermata: nessun errore e la data di conferma resta', async () => {
      const f = fir()
      const confermata = {
        identificativo: CF,
        num_iscr_sito: SITO,
        data_conferma: '2026-12-02T08:00:00Z',
      }
      const aperta = { identificativo: CF, num_iscr_sito: SITO, data_conferma: null }
      const { aggiorna, copie } = costruisci([f], () => [
        item({ trasportatori: [confermata, aperta] }),
      ])
      await aggiorna.execute(TENANT, { firId: f.id })
      const t = copie.righe.find(r => r.ruolo === 'TRASPORTATORE')!
      expect(t.stato).toBe('CONFERMATA')
      expect(t.confermataIl).toBeInstanceOf(Date)
    })

    it('pagine: legge fino all ultima', async () => {
      const f = fir()
      const { aggiorna, client } = costruisci([f], () => [])
      client.elencaCopieDigitaliPerSoggetto
        .mockResolvedValueOnce({
          risultati: [item({ identificativo: 'a' })],
          paging: { page: 1, pageSize: 1, pageCount: 2, totalRecordCount: 2 },
        })
        .mockResolvedValueOnce({
          risultati: [item({ identificativo: 'b', numero_fir: 'ZZZZ99999ZZ' })],
          paging: { page: 2, pageSize: 1, pageCount: 2, totalRecordCount: 2 },
        })
      const esito = await aggiorna.execute(TENANT)
      expect(esito.lette).toBe(2)
    })
  })

  describe('ConfermaCopiaRicevutaUseCase', () => {
    it('conferma con il ruolo del contratto e registra CONFERMATA', async () => {
      const f = fir()
      const { conferma, client, copie } = costruisci([f], () => [
        item({ produttore: { identificativo: CF, num_iscr_sito: SITO, data_conferma: null } }),
      ])
      const esito = await conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      expect(client.confermaCopiaDigitale).toHaveBeenCalledWith(
        SITO,
        'copia-1',
        { ruolo: 'Produttore' },
        TENANT
      )
      expect(esito).toMatchObject({ giaConfermata: false, copia: { stato: 'CONFERMATA' } })
      expect(copie.righe[0].confermataIl).toBeInstanceOf(Date)
    })

    it('uno per ruolo: produttore e trasportatore sono due conferme distinte', async () => {
      const f = fir()
      const { conferma, client } = costruisci([f], () => [
        item({ trasportatori: [{ identificativo: CF, num_iscr_sito: SITO, data_conferma: null }] }),
      ])
      await conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'TRASPORTATORE' })
      expect(client.confermaCopiaDigitale).toHaveBeenCalledTimes(1)
      expect(client.confermaCopiaDigitale.mock.calls[0][2]).toEqual({ ruolo: 'Trasportatore' })
      await conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      expect(client.confermaCopiaDigitale).toHaveBeenCalledTimes(2)
      expect(client.confermaCopiaDigitale.mock.calls[1][2]).toEqual({ ruolo: 'Produttore' })
    })

    it('gia confermata: nessuna chiamata di conferma', async () => {
      const f = fir()
      const { conferma, client } = costruisci([f], () => [
        item({ produttore: { identificativo: CF, data_conferma: '2026-12-02T08:00:00Z' } }),
      ])
      const esito = await conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      expect(esito.giaConfermata).toBe(true)
      expect(client.confermaCopiaDigitale).not.toHaveBeenCalled()
    })

    it('senza una copia per quel ruolo: 409 COPIA_NON_DISPONIBILE', async () => {
      const f = fir()
      const { conferma } = costruisci([f], () => [])
      await expect(
        conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_NON_DISPONIBILE' } })
    })

    it('il destinatario non conferma: COPIA_RUOLO_NON_VALIDO', async () => {
      const f = fir()
      const { conferma } = costruisci([f], () => [])
      await expect(
        conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'DESTINATARIO' })
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_RUOLO_NON_VALIDO' } })
    })

    it('403/404 dell ente: COPIA_NON_CONSENTITA, nulla segnato come confermato', async () => {
      const f = fir()
      const { conferma, client, copie } = costruisci([f], () => [item()])
      client.confermaCopiaDigitale.mockRejectedValue(
        new RentriApiError(404, 'Not Found', undefined, false)
      )
      await expect(
        conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      ).rejects.toMatchObject({ metadata: { rule: 'COPIA_NON_CONSENTITA' } })
      expect(copie.righe[0].stato).toBe('DA_CONFERMARE')
    })

    it('FIR di un altro tenant, modulo spento', async () => {
      const f = fir()
      const { conferma, moduli } = costruisci([f], () => [item()])
      await expect(
        conferma.execute({ firId: f.id, tenantId: 'altro', ruolo: 'PRODUTTORE' })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
      moduli.moduliAttivi.mockResolvedValue([])
      await expect(
        conferma.execute({ firId: f.id, tenantId: TENANT, ruolo: 'PRODUTTORE' })
      ).rejects.toMatchObject({ metadata: { rule: 'MODULO_NON_ATTIVO' } })
    })
  })

  describe('LeggiCopieFirUseCase', () => {
    it('destinatario di un FIR chiuso senza copia: puoRestituire', async () => {
      const f = fir()
      const { leggi } = costruisci([f], () => [])
      expect(await leggi.execute(f.id, TENANT)).toMatchObject({
        puoRestituire: true,
        ruoliDaConfermare: [],
      })
    })

    it('copia gia restituita: non si puo restituire di nuovo; ruoli da confermare elencati', async () => {
      const f = fir()
      const { leggi, copie } = costruisci([f], () => [])
      await copie.registra(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        ruolo: 'DESTINATARIO',
        stato: 'CARICATA',
        identificativoEnte: 'x',
      })
      await copie.registra(TENANT, {
        firId: f.id,
        numeroFir: NUMERO,
        ruolo: 'PRODUTTORE',
        stato: 'DA_CONFERMARE',
        identificativoEnte: 'x',
      })
      expect(await leggi.execute(f.id, TENANT)).toMatchObject({
        puoRestituire: false,
        ruoliDaConfermare: ['PRODUTTORE'],
      })
    })

    it('con un destinatario successivo puoRestituire e solo suo, non del destinatario di partenza', async () => {
      const f = fir()
      const { leggi } = costruisci([f], () => [])
      const successivi = (leggi as any).destinatarioCorrente
        .successivi as DestinatariSuccessiviInMemoria
      await successivi.aggiungi(TENANT, f.id, {
        destinatarioId: null,
        sedeId: null,
        denominazione: 'Nuovo',
        codiceFiscale: '99999999999',
        numIscrSito: null,
        indirizzo: null,
        corpo: {},
        eventoInvioId: 'ev1',
      })
      expect((await leggi.execute(f.id, TENANT)).puoRestituire).toBe(false) // il tenant e quello di partenza
    })

    it('l apertura del dettaglio NON chiama l ente: decide il dato locale', async () => {
      const f = fir()
      const { leggi } = costruisci([f], () => [])
      const api = (leggi as any).destinatarioCorrente.rentriApi.leggiFormulario as jest.Mock
      const r = await leggi.execute(f.id, TENANT)
      expect(r.puoRestituire).toBe(true)
      expect(api).not.toHaveBeenCalled()
    })

    it('FIR non chiuso o azienda non destinataria: non si puo restituire; altro tenant: NOT_FOUND', async () => {
      const aperto = FIR.create({
        produttoreId: 'p',
        trasportatoreId: 't',
        destinatarioId: 'd',
        tenantId: TENANT,
        rifiuto: { cerCode: '150101', quantita: 100 },
        destinatario: { ragioneSociale: 'Dest', partitaIva: CF },
      } as any)
      aperto.emetti('FIR-TEST-000002', { firmatario: 'x', timestamp: new Date(), certificato: 'c' })
      aperto.markRENTRISynced('BCDFG000002BC')
      aperto.applyRentriStato('InserimentoAccettazione')
      const { leggi } = costruisci([aperto], () => [])
      expect((await leggi.execute(aperto.id, TENANT)).puoRestituire).toBe(false)
      await expect(leggi.execute(aperto.id, 'altro')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
  })
})
