/**
 * Lettura delle fatture ricevute (4.5p) contro un Postgres reale, COME `wasteflow_app`: filtri,
 * ricerca senza jolly, ordine, paginazione, scarichi, scartate e isolamento fra aziende.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL =
  urlComeRuolo(
    'wasteflow_app',
    process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
    urlProprietario
  ) + '&connection_limit=10'

import { randomUUID } from 'node:crypto'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import {
  xmlFatturaRicevutaFake,
  type DatiFatturaRicevutaFake,
} from '../../../infrastructure/sdi/fake/fattura-ricevuta-fake'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { ArchiviaFattureRicevuteService } from './archivia-fatture-ricevute.service'
import { LetturaFattureRicevuteService } from './lettura-fatture-ricevute.service'
import { RisolviArrivoScartatoService } from './risolvi-arrivo-scartato.service'

describe('LetturaFattureRicevuteService (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const tenantCreati: string[] = []
  const utenteId = randomUUID()
  let app: PrismaService
  let archivio: ArchiviaFattureRicevuteService
  let lettura: LetturaFattureRicevuteService
  let risolvi: RisolviArrivoScartatoService
  let a: string
  let altra: string
  let conAllegato: string
  let xmlConAllegato: Buffer

  const pagina = { pagina: 1, perPagina: 25 }
  const numeri = async (filtri: object, tenantId = a) =>
    (await lettura.elenco(tenantId, { ...pagina, ...filtri })).elementi.map(e => e.numero)

  async function azienda() {
    const partitaIva = partitaIvaUnica()
    const t = await owner.tenant.create({
      data: { partitaIva, ragioneSociale: 'Passive SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    return { id: t.id, partitaIva }
  }

  async function carica(
    tenantId: string,
    d: DatiFatturaRicevutaFake,
    opzioni: {
      allegato?: string
      provider?: boolean
      prova?: boolean
      nomeFile?: string
    } = {}
  ) {
    let xml = xmlFatturaRicevutaFake(d).toString('utf8')
    if (opzioni.allegato) {
      xml = xml.replace(
        '</FatturaElettronicaBody>',
        `<Allegati><NomeAttachment>${opzioni.allegato}</NomeAttachment>` +
          `<Attachment>${Buffer.from('contenuto allegato').toString('base64')}</Attachment>` +
          '</Allegati></FatturaElettronicaBody>'
      )
    }
    const contenuto = Buffer.from(xml, 'utf8')
    const esito = await archivio.archivia(
      tenantId,
      { nomeFile: opzioni.nomeFile ?? `${randomUUID()}.xml`, contenuto },
      opzioni.provider || opzioni.prova
        ? {
            tipo: 'PROVIDER',
            provider: 'fake',
            ambiente: opzioni.prova ? 'SANDBOX' : 'PRODUZIONE',
            idProvider: randomUUID(),
          }
        : { tipo: 'CARICAMENTO', utenteId }
    )
    expect(esito.esito).toBe('ARCHIVIATO')
    return { id: esito.fatture[0].id, contenuto }
  }

  beforeAll(async () => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    archivio = new ArchiviaFattureRicevuteService(app)
    lettura = new LetturaFattureRicevuteService(app)
    risolvi = new RisolviArrivoScartatoService(app)
    const prima = await azienda()
    const seconda = await azienda()
    a = prima.id
    altra = seconda.id
    const d = (numero: string, data: string, tipo = 'TD01', cedente = '01234567890') => ({
      cessionario: prima.partitaIva,
      cedente,
      tipo,
      numero,
      data,
    })
    await carica(a, d('1000', '2026-01-10'))
    await carica(a, d('100%', '2026-02-10', 'TD16'), { provider: true })
    await carica(a, d('A_1', '2026-03-10', 'TD04', '09999999999'))
    const ultima = await carica(a, d('AB1', '2026-04-10'), { allegato: 'nota "uno".pdf' })
    conAllegato = ultima.id
    xmlConAllegato = ultima.contenuto
    await carica(altra, { ...d('ALTRUI', '2026-05-10'), cessionario: seconda.partitaIva })
  })
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
  })

  it('elenco: solo le fatture dell’azienda, per data decrescente, con tutti i campi', async () => {
    const r = await lettura.elenco(a, pagina)

    expect(r.totale).toBe(4)
    expect(r.elementi.map(e => e.numero)).toEqual(['AB1', 'A_1', '100%', '1000'])
    expect(r.elementi[0]).toEqual({
      id: conAllegato,
      cedente: 'Fornitore di prova 01234567890',
      cedenteId: 'IT01234567890',
      tipoDocumento: 'TD01',
      numero: 'AB1',
      data: '2026-04-10',
      totale: '122.00',
      divisa: 'EUR',
      daProvider: false,
      daCaricamento: true,
      firmato: false,
      nAllegati: 1,
      arrivataIl: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      prova: false,
    })
  })

  it('filtro per tipo, origine e intervallo di date', async () => {
    expect(await numeri({ tipo: 'TD16' })).toEqual(['100%'])
    expect(await numeri({ origine: 'PROVIDER' })).toEqual(['100%'])
    expect(await numeri({ origine: 'CARICAMENTO' })).toEqual(['AB1', 'A_1', '1000'])
    expect(await numeri({ dal: '2026-02-10', al: '2026-03-10' })).toEqual(['A_1', '100%'])
  })

  it('ricerca: denominazione, numero e identificativo, senza jolly', async () => {
    expect(await numeri({ q: '100%' })).toEqual(['100%'])
    expect(await numeri({ q: 'a_1' })).toEqual(['A_1'])
    expect(await numeri({ q: '%' })).toEqual(['100%'])
    expect(await numeri({ q: '\\' })).toEqual([])
    expect(await numeri({ q: 'PROVA 0999' })).toEqual(['A_1'])
    expect(await numeri({ q: 'it0999' })).toEqual(['A_1'])
    expect(await numeri({ q: 'ALTRUI' })).toEqual([])
    expect(await numeri({ q: 'a\u0000b1' })).toEqual(['AB1'])
  })

  it('paginazione: il totale conta tutto il filtro', async () => {
    const r = await lettura.elenco(a, { pagina: 2, perPagina: 3 })
    expect(r.totale).toBe(4)
    expect(r.elementi.map(e => e.numero)).toEqual(['1000'])
    expect((await lettura.elenco(a, { pagina: 9, perPagina: 3 })).elementi).toEqual([])
  })

  it('fatture di prova: riconoscibili ovunque, contate a parte, filtrabili', async () => {
    const az = await azienda()
    const d = (numero: string) => ({
      cessionario: az.partitaIva,
      cedente: '01234567890',
      tipo: 'TD01',
      numero,
      data: '2026-01-10',
    })
    const vera = await carica(az.id, d('VERA'), { provider: true, nomeFile: 'v.xml' })
    const prova = await carica(az.id, d('PROVA'), {
      prova: true,
      nomeFile: 'p.xml',
      allegato: 'nota.pdf',
    })
    await carica(az.id, d('A-MANO'))

    const tutte = await lettura.elenco(az.id, pagina)
    expect(tutte.elementi.filter(e => e.prova).map(e => e.numero)).toEqual(['PROVA'])
    expect(tutte).toMatchObject({ totale: 3, totaleProva: 1 })
    expect(await numeri({ prova: 'SOLE' }, az.id)).toEqual(['PROVA'])
    expect((await numeri({ prova: 'ESCLUSE' }, az.id)).sort()).toEqual(['A-MANO', 'VERA'])
    expect(await lettura.elenco(az.id, { ...pagina, prova: 'ESCLUSE' })).toMatchObject({
      totale: 2,
      totaleProva: 0,
    })

    expect((await lettura.dettaglio(az.id, prova.id)).prova).toBe(true)
    expect(await lettura.html(az.id, prova.id)).toContain('Fattura di prova')
    // Il nome avvisa anche fuori dall'app; il contenuto resta l'originale.
    const originale = await lettura.originale(az.id, prova.id)
    expect(originale.nomeFile).toBe('PROVA_p.xml')
    expect(originale.contenuto.equals(prova.contenuto)).toBe(true)
    expect((await lettura.allegato(az.id, prova.id, 0)).nomeFile).toBe('PROVA_nota.pdf')

    expect((await lettura.dettaglio(az.id, vera.id)).prova).toBe(false)
    expect(await lettura.html(az.id, vera.id)).not.toContain('Fattura di prova')
    expect((await lettura.originale(az.id, vera.id)).nomeFile).toBe('v.xml')
  })

  it('dettaglio, html, originale e allegato', async () => {
    const d = await lettura.dettaglio(a, conAllegato)
    expect(d).toMatchObject({
      numero: 'AB1',
      caricataDa: utenteId,
      allegati: [{ indice: 0, nome: 'nota "uno".pdf', dimensione: 18 }],
    })
    expect(d.nomeFile).toMatch(/\.xml$/)
    expect(d).not.toHaveProperty('dati')

    expect(await lettura.html(a, conAllegato)).toContain('Fornitore di prova 01234567890')

    const originale = await lettura.originale(a, conAllegato)
    expect(originale.contenuto.equals(xmlConAllegato)).toBe(true)
    expect(originale.nomeFile).toBe(d.nomeFile)

    const allegato = await lettura.allegato(a, conAllegato, 0)
    expect(allegato.nomeFile).toBe('nota "uno".pdf')
    expect(allegato.contenuto.toString()).toBe('contenuto allegato')

    await expect(lettura.allegato(a, conAllegato, 1)).rejects.toMatchObject({
      response: { error: 'ALLEGATO_NON_TROVATO' },
      status: 404,
    })
  })

  it('id di un’altra azienda (o inesistente): 404 ovunque', async () => {
    const nonTrovata = { status: 404, response: { error: 'FATTURA_RICEVUTA_NON_TROVATA' } }
    for (const [tenantId, id] of [
      [altra, conAllegato],
      [a, randomUUID()],
    ]) {
      await expect(lettura.dettaglio(tenantId, id)).rejects.toMatchObject(nonTrovata)
      await expect(lettura.html(tenantId, id)).rejects.toMatchObject(nonTrovata)
      await expect(lettura.originale(tenantId, id)).rejects.toMatchObject(nonTrovata)
      await expect(lettura.allegato(tenantId, id, 0)).rejects.toMatchObject(nonTrovata)
    }
  })

  it('scartate: solo gli eventi scartati dell’azienda, dal più recente, senza il prefisso', async () => {
    const evento = (tenantId: string, esito: string | null, corpo: object, ricevutoIl: string) =>
      owner.eventoSdiRicevuto.create({
        data: {
          tenantId,
          provider: 'fake',
          idEventoProvider: randomUUID(),
          corpo,
          esitoElaborazione: esito,
          ricevutoIl: new Date(ricevutoIl),
        },
      })
    const corpo = { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: 'x', nomeFile: 'b.xml' }
    const vecchio = await evento(a, 'SCARTATA:CESSIONARIO_DIVERSO', corpo, '2026-05-01T10:00:00Z')
    const nuovo = await evento(
      a,
      'SCARTATA:PROVIDER_NON_DISPONIBILE',
      { tipoEvento: 'FATTURA_RICEVUTA', ambiente: 'SANDBOX' },
      '2026-05-02T10:00:00Z'
    )
    await evento(a, 'ARCHIVIATA', { ...corpo, idFatturaProvider: 'y' }, '2026-05-03T10:00:00Z')
    await evento(a, null, corpo, '2026-05-03T10:00:00Z')
    await evento(altra, 'SCARTATA:FILE_NON_VALIDO', corpo, '2026-05-03T10:00:00Z')

    expect(await lettura.scartate(a, pagina)).toEqual({
      totale: 2,
      elementi: [
        {
          id: nuovo.id,
          ricevutoIl: '2026-05-02T10:00:00.000Z',
          provider: 'fake',
          nomeFile: null,
          motivo: 'PROVIDER_NON_DISPONIBILE',
          prova: true,
          risolto: null,
        },
        {
          id: vecchio.id,
          ricevutoIl: '2026-05-01T10:00:00.000Z',
          provider: 'fake',
          nomeFile: 'b.xml',
          motivo: 'CESSIONARIO_DIVERSO',
          prova: false,
          risolto: null,
        },
      ],
      risolti: 0,
    })
    expect((await lettura.scartate(a, { pagina: 2, perPagina: 1 })).elementi[0].id).toBe(vecchio.id)
  })

  it('scartate: sparisce l’arrivo poi caricato a mano, riconosciuto dal nome SDI del file', async () => {
    const azienda1 = await azienda()
    const azienda2 = await azienda()
    const scartato = (nomeFile: string) =>
      owner.eventoSdiRicevuto.create({
        data: {
          tenantId: azienda1.id,
          provider: 'fake',
          idEventoProvider: randomUUID(),
          corpo: { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: randomUUID(), nomeFile },
          esitoElaborazione: 'SCARTATA:PROVIDER_NON_DISPONIBILE',
        },
      })
    const archivia = (chi: typeof azienda1, numero: string, nomeFile: string, provider = false) =>
      carica(
        chi.id,
        {
          cessionario: chi.partitaIva,
          cedente: '01234567890',
          tipo: 'TD01',
          numero,
          data: '2026-01-10',
        },
        { nomeFile, provider }
      )
    // Risolti: stesso nome, anche se a mano si e' caricato il contenuto senza firma.
    await scartato('IT01234567890_00001.xml')
    await scartato('IT01234567890_00002.xml.p7m')
    await archivia(azienda1, '1', 'IT01234567890_00001.xml')
    await archivia(azienda1, '2', 'IT01234567890_00002.xml')
    // Da risolvere: mai caricato, nome generico, maiuscole diverse, altra azienda, arrivo dal provider.
    const restano = [
      await scartato('IT01234567890_00003.xml'),
      await scartato('fattura.xml'),
      await scartato('IT01234567890_0000a.xml'),
      await scartato('IT01234567890_00004.xml'),
      await scartato('IT01234567890_00005.xml'),
    ]
    await archivia(azienda1, '3', 'fattura.xml')
    await archivia(azienda1, '4', 'IT01234567890_0000A.xml')
    await archivia(azienda2, '5', 'IT01234567890_00004.xml')
    await archivia(azienda1, '6', 'IT01234567890_00005.xml', true)

    const r = await lettura.scartate(azienda1.id, pagina)

    expect(r.elementi.map(e => e.id).sort()).toEqual(restano.map(e => e.id).sort())
    expect(r.totale).toBe(5)
  })

  it('scartate: sparisce l’arrivo la cui fattura è poi entrata con un altro evento', async () => {
    const azienda1 = await azienda()
    const azienda2 = await azienda()
    const evento = (tenantId: string, idFattura: string, esito: string, provider = 'fake') =>
      owner.eventoSdiRicevuto.create({
        data: {
          tenantId,
          provider,
          idEventoProvider: randomUUID(),
          corpo: { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: idFattura },
          esitoElaborazione: esito,
        },
      })
    const scarto = 'SCARTATA:PROVIDER_NON_DISPONIBILE'
    await evento(azienda1.id, 'archiviata', scarto)
    await evento(azienda1.id, 'archiviata', 'ARCHIVIATA')
    await evento(azienda1.id, 'presente', scarto)
    await evento(azienda1.id, 'presente', 'GIA_PRESENTE')
    // Restano: nessun altro evento, un altro provider, un'altra azienda, un altro scarto.
    const sola = await evento(azienda1.id, 'sola', scarto)
    const altroProvider = await evento(azienda1.id, 'provider', scarto)
    await evento(azienda1.id, 'provider', 'ARCHIVIATA', 'openapi')
    const altraAzienda = await evento(azienda1.id, 'azienda', scarto)
    await evento(azienda2.id, 'azienda', 'ARCHIVIATA')
    const doppia = await evento(azienda1.id, 'doppia', scarto)
    const doppiaBis = await evento(azienda1.id, 'doppia', 'SCARTATA:ERRORE_ARCHIVIAZIONE')

    // Lo stesso id in un altro ambiente e' un'altra fattura; senza ambiente (eventi vecchi) vale come prima.
    const conAmbiente = (idFattura: string, esito: string, ambiente: string) =>
      owner.eventoSdiRicevuto.create({
        data: {
          tenantId: azienda1.id,
          provider: 'fake',
          idEventoProvider: randomUUID(),
          corpo: { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: idFattura, ambiente },
          esitoElaborazione: esito,
        },
      })
    const diProduzione = await conAmbiente('ambiente', scarto, 'PRODUZIONE')
    await conAmbiente('ambiente', 'ARCHIVIATA', 'SANDBOX')
    await evento(azienda1.id, 'vecchio', scarto)
    await conAmbiente('vecchio', 'ARCHIVIATA', 'SANDBOX')

    const r = await lettura.scartate(azienda1.id, pagina)

    expect(r.totale).toBe(6)
    expect(r.elementi.map(e => e.id).sort()).toEqual(
      [sola.id, altroProvider.id, altraAzienda.id, doppia.id, doppiaBis.id, diProduzione.id].sort()
    )
  })

  describe('arrivi scartati: segna come risolto', () => {
    const utente = async (tenantId: string) => {
      const sigla = randomUUID().slice(0, 8)
      return owner.user.create({
        data: {
          tenantId,
          keycloakId: `kc-ris-${sigla}`,
          fiscalCode: `RIS${sigla}`,
          firstName: 'Ada',
          lastName: 'Prova',
          email: `ris-${sigla}@example.test`,
          role: 'ADMIN',
        },
      })
    }
    const evento = (tenantId: string, esito: string | null = 'SCARTATA:FILE_NON_VALIDO') =>
      owner.eventoSdiRicevuto.create({
        data: {
          tenantId,
          provider: 'fake',
          idEventoProvider: randomUUID(),
          corpo: {
            tipoEvento: 'FATTURA_RICEVUTA',
            idFatturaProvider: 'fattura-1',
            nomeFile: 'IT01234567890_00001.xml',
            ambiente: 'PRODUZIONE',
          },
          elaboratoIl: esito === null ? null : new Date(),
          esitoElaborazione: esito,
        },
      })

    it('passa dagli aperti ai risolti con chi, quando e perché; resta nell’audit', async () => {
      const { id: t } = await azienda()
      const u = await utente(t)
      const e = await evento(t)

      await risolvi.risolvi(t, u.id, e.id, 'Caricata a mano')

      expect(await lettura.scartate(t, pagina)).toEqual({ elementi: [], totale: 0, risolti: 1 })
      const r = await lettura.scartate(t, { ...pagina, vista: 'RISOLTI' })
      expect(r).toMatchObject({ totale: 1, risolti: 1 })
      expect(r.elementi[0]).toMatchObject({
        id: e.id,
        motivo: 'FILE_NON_VALIDO',
        risolto: { il: expect.any(String), da: 'Ada Prova', motivo: 'Caricata a mano' },
      })
      const dopo = await owner.eventoSdiRicevuto.findUniqueOrThrow({ where: { id: e.id } })
      expect(dopo).toMatchObject({
        esitoElaborazione: 'SCARTATA:FILE_NON_VALIDO',
        risoltoDa: u.id,
      })
      expect(await owner.activityLog.findMany({ where: { tenantId: t } })).toEqual([
        expect.objectContaining({
          userId: u.id,
          action: 'SDI_ARRIVO_SCARTATO_RISOLTO',
          metadata: { eventoId: e.id, scarto: 'FILE_NON_VALIDO', motivo: 'Caricata a mano' },
        }),
      ])
      await owner.activityLog.deleteMany({ where: { tenantId: t } })
    })

    it('un nuovo arrivo della stessa fattura resta visibile', async () => {
      const { id: t } = await azienda()
      const u = await utente(t)
      await risolvi.risolvi(t, u.id, (await evento(t)).id, 'Gestita col fornitore')
      const nuovo = await evento(t)

      const r = await lettura.scartate(t, pagina)

      expect(r).toMatchObject({ totale: 1, risolti: 1 })
      expect(r.elementi.map(x => x.id)).toEqual([nuovo.id])
      await owner.activityLog.deleteMany({ where: { tenantId: t } })
    })

    it('già risolto: 409 e resta il primo motivo; non scartato o di un’altra azienda: 404', async () => {
      const { id: t } = await azienda()
      const { id: t2 } = await azienda()
      const u = await utente(t)
      const e = await evento(t)
      await risolvi.risolvi(t, u.id, e.id, 'primo')
      await expect(risolvi.risolvi(t, u.id, e.id, 'secondo')).rejects.toMatchObject({
        response: { error: 'ARRIVO_GIA_RISOLTO' },
      })
      for (const x of [await evento(t, 'ARCHIVIATA'), await evento(t, null), await evento(t2)]) {
        await expect(risolvi.risolvi(t, u.id, x.id, 'm')).rejects.toMatchObject({
          response: { error: 'ARRIVO_NON_TROVATO' },
        })
      }
      const righe = await owner.eventoSdiRicevuto.findMany({
        where: { tenantId: { in: [t, t2] }, risoltoIl: { not: null } },
      })
      expect(righe.map(x => x.risoltoMotivo)).toEqual(['primo'])
      expect(await owner.activityLog.count({ where: { tenantId: { in: [t, t2] } } })).toBe(1)
      await owner.activityLog.deleteMany({ where: { tenantId: t } })
    })

    it('chi, quando e motivo stanno insieme: il database rifiuta una riga a metà', async () => {
      const { id: t } = await azienda()
      const e = await evento(t)
      for (const data of [{ risoltoIl: new Date() }, { risoltoMotivo: 'solo motivo' }]) {
        await expect(owner.eventoSdiRicevuto.update({ where: { id: e.id }, data })).rejects.toThrow(
          /eventi_sdi_ricevuti_risolto_completo/
        )
      }
    })
  })
})
