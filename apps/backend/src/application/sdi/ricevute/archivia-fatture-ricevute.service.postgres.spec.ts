/**
 * Archiviazione delle fatture ricevute (4.5p) contro un Postgres reale, COME `wasteflow_app`:
 * anti-doppione fra i due canali, controllo del cessionario, lotti, concorrenza e RLS.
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

import { createHash, randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import * as forge from 'node-forge'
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
import {
  ArchiviaFattureRicevuteService,
  FATTURE_MASSIME_PER_FILE,
  type OrigineArchiviazione,
} from './archivia-fatture-ricevute.service'

const CEDENTE = '01234567890'

/** SignedData minimo con contenuto attaccato: la firma non viene verificata. */
function p7m(contenuto: Buffer): Buffer {
  const { asn1 } = forge
  const U = asn1.Class.UNIVERSAL
  const C = asn1.Class.CONTEXT_SPECIFIC
  const seq = (v: forge.asn1.Asn1[]) => asn1.create(U, asn1.Type.SEQUENCE, true, v)
  const set = (v: forge.asn1.Asn1[]) => asn1.create(U, asn1.Type.SET, true, v)
  const oid = (v: string) => asn1.create(U, asn1.Type.OID, false, asn1.oidToDer(v).getBytes())
  const dati = seq([
    oid(forge.pki.oids.data),
    asn1.create(C, 0, true, [
      asn1.create(U, asn1.Type.OCTETSTRING, false, contenuto.toString('binary')),
    ]),
  ])
  const firmato = seq([
    asn1.create(U, asn1.Type.INTEGER, false, asn1.integerToDer(1).getBytes()),
    set([]),
    dati,
    set([]),
  ])
  const radice = seq([oid(forge.pki.oids.signedData), asn1.create(C, 0, true, [firmato])])
  return Buffer.from(asn1.toDer(radice).getBytes(), 'binary')
}

/** Lotto: un body per ogni numero, a partire dal body della fattura `d`. */
function lotto(d: DatiFatturaRicevutaFake, numeri: (string | null)[]): Buffer {
  const xml = xmlFatturaRicevutaFake(d).toString('utf8')
  const body = /<FatturaElettronicaBody>.*<\/FatturaElettronicaBody>/s.exec(xml)![0]
  const bodies = numeri.map(n =>
    body.replace(/<Numero>.*?<\/Numero>/, n === null ? '' : `<Numero>${n}</Numero>`)
  )
  return Buffer.from(xml.replace(body, bodies.join('')), 'utf8')
}

describe('ArchiviaFattureRicevuteService (Postgres reale, ruolo wasteflow_app)', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const tenantCreati: string[] = []
  const utenteId = randomUUID()
  let app: PrismaService
  let servizio: ArchiviaFattureRicevuteService

  const CARICAMENTO: OrigineArchiviazione = { tipo: 'CARICAMENTO', utenteId }
  const dalProvider = (
    idProvider: string,
    ambiente: 'SANDBOX' | 'PRODUZIONE' = 'PRODUZIONE'
  ): OrigineArchiviazione => ({
    tipo: 'PROVIDER',
    provider: 'fake',
    ambiente,
    idProvider,
  })

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
    app = creaPrismaServiceApplicativo()
    servizio = new ArchiviaFattureRicevuteService(app)
  })
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await owner.$disconnect()
    await app?.$disconnect()
  })

  async function azienda(partitaIva = partitaIvaUnica(), codiceFiscale: string | null = null) {
    const t = await owner.tenant.create({
      data: { partitaIva, codiceFiscale, ragioneSociale: 'Passive SRL', country: 'IT' },
    })
    tenantCreati.push(t.id)
    return { id: t.id, partitaIva }
  }

  const dati = (
    cessionario: string,
    over: Partial<DatiFatturaRicevutaFake> = {}
  ): DatiFatturaRicevutaFake => ({
    cessionario,
    cedente: CEDENTE,
    tipo: 'TD01',
    numero: '42',
    data: '2026-03-15',
    ...over,
  })

  const file = (contenuto: Buffer, nomeFile = 'IT01234567890_00001.xml') => ({
    nomeFile,
    contenuto,
  })

  const fatture = (tenantId: string) =>
    owner.fatturaRicevuta.findMany({ where: { tenantId }, orderBy: { numero: 'asc' } })
  const files = (tenantId: string) => owner.fileFatturaRicevuta.findMany({ where: { tenantId } })
  const conteggi = async (tenantId: string) => ({
    file: (await files(tenantId)).length,
    fatture: (await fatture(tenantId)).length,
  })

  it('archivia una fattura caricata a mano', async () => {
    const a = await azienda()
    const xml = xmlFatturaRicevutaFake(dati(a.partitaIva))

    const esito = await servizio.archivia(a.id, file(xml, '../cartella/fattura.xml'), CARICAMENTO)

    const [riga] = await fatture(a.id)
    expect(esito).toEqual({
      nomeFile: 'fattura.xml',
      esito: 'ARCHIVIATO',
      motivo: null,
      motivi: [],
      fatture: [
        {
          id: riga.id,
          numero: '42',
          data: '2026-03-15',
          cedente: `Fornitore di prova ${CEDENTE}`,
          tipoDocumento: 'TD01',
          esito: 'NUOVA',
        },
      ],
    })
    expect(riga).toMatchObject({
      daCaricamento: true,
      daProvider: false,
      origine: 'CARICAMENTO',
      caricataDa: utenteId,
      cedenteId: `IT${CEDENTE}`,
      cessionarioId: `IT${a.partitaIva}`,
      divisa: 'EUR',
      indiceBody: 0,
    })
    expect(riga.totale.toFixed(2)).toBe('122.00')
    expect(riga.data.toISOString()).toBe('2026-03-15T00:00:00.000Z')
    expect(riga.dati).toMatchObject({
      cedente: { denominazione: `Fornitore di prova ${CEDENTE}`, idCodice: CEDENTE },
      causale: [],
      pagamento: null,
      allegati: [],
      totaleCalcolato: false,
    })
    expect(Object.keys(riga.dati as object).sort()).toEqual(
      [
        'allegati',
        'causale',
        'cedente',
        'pagamento',
        'riepiloghi',
        'righe',
        'totaleCalcolato',
      ].sort()
    )
    const [salvato] = await files(a.id)
    expect(salvato).toMatchObject({
      id: riga.fileId,
      nomeFile: 'fattura.xml',
      origine: 'CARICAMENTO',
      provider: null,
      idProvider: null,
      caricatoDa: utenteId,
      firmato: false,
      dimensione: xml.length,
      sha256: createHash('sha256').update(xml).digest('hex'),
    })
    expect(Buffer.from(salvato.contenuto).equals(xml)).toBe(true)
  })

  it('lo stesso file ricaricato è «già presente» senza nuove righe', async () => {
    const a = await azienda()
    const f = file(xmlFatturaRicevutaFake(dati(a.partitaIva)))
    const primo = await servizio.archivia(a.id, f, CARICAMENTO)

    const secondo = await servizio.archivia(a.id, f, CARICAMENTO)

    expect(secondo.esito).toBe('GIA_PRESENTE')
    expect(secondo.fatture).toEqual([{ ...primo.fatture[0], esito: 'GIA_PRESENTE' }])
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1 })
  })

  it('stessa fattura dal provider in p7m dopo il caricamento in xml: nessun doppione, canale aggiunto', async () => {
    const a = await azienda()
    const xml = xmlFatturaRicevutaFake(dati(a.partitaIva))
    await servizio.archivia(a.id, file(xml), CARICAMENTO)

    const esito = await servizio.archivia(a.id, file(p7m(xml), 'f.xml.p7m'), dalProvider('p-1'))

    expect(esito.esito).toBe('GIA_PRESENTE')
    const righe = await fatture(a.id)
    expect(righe).toHaveLength(1)
    expect(righe[0]).toMatchObject({
      daProvider: true,
      daCaricamento: true,
      origine: 'CARICAMENTO',
    })
    expect(await files(a.id)).toHaveLength(1)
  })

  it('un p7m dal provider è archiviato come firmato e il caricamento aggiunge il canale', async () => {
    const a = await azienda()
    const xml = xmlFatturaRicevutaFake(dati(a.partitaIva))
    await servizio.archivia(a.id, file(p7m(xml), 'f.xml.p7m'), dalProvider('p-1'))
    const [salvato] = await files(a.id)
    expect(salvato).toMatchObject({
      firmato: true,
      origine: 'PROVIDER',
      provider: 'fake',
      idProvider: 'p-1',
      caricatoDa: null,
    })

    await servizio.archivia(a.id, file(xml), CARICAMENTO)

    expect((await fatture(a.id))[0]).toMatchObject({
      origine: 'PROVIDER',
      daProvider: true,
      daCaricamento: true,
      caricataDa: null,
    })
    expect(await files(a.id)).toHaveLength(1)
  })

  it('una fattura di prova non nasconde quella vera con la stessa chiave, né il contrario', async () => {
    const a = await azienda()
    const f = file(xmlFatturaRicevutaFake(dati(a.partitaIva)))
    const ambienti = async () =>
      (await fatture(a.id)).map(r => [r.ambiente, r.daProvider, r.daCaricamento]).sort()

    const prova = await servizio.archivia(a.id, f, dalProvider('p-1', 'SANDBOX'))
    expect(prova.esito).toBe('ARCHIVIATO')
    // Lo stesso id in produzione e' un'altra fattura, anche a contenuto identico.
    const vera = await servizio.archivia(a.id, f, dalProvider('p-1', 'PRODUZIONE'))
    expect(vera.esito).toBe('ARCHIVIATO')
    expect(await ambienti()).toEqual([
      ['PRODUZIONE', true, false],
      ['SANDBOX', true, false],
    ])

    // Caricata a mano: e' quella vera. Ripetuta dalla prova: e' quella di prova.
    expect((await servizio.archivia(a.id, f, CARICAMENTO)).fatture[0]).toMatchObject({
      id: vera.fatture[0].id,
      esito: 'GIA_PRESENTE',
    })
    expect(
      (await servizio.archivia(a.id, f, dalProvider('p-1', 'SANDBOX'))).fatture[0]
    ).toMatchObject({ id: prova.fatture[0].id, esito: 'GIA_PRESENTE' })
    expect(await ambienti()).toEqual([
      ['PRODUZIONE', true, true],
      ['SANDBOX', true, false],
    ])
    expect(await files(a.id)).toHaveLength(1)
  })

  it('caricare a mano un file gia presente come prova chiede conferma prima di scrivere', async () => {
    const a = await azienda()
    const d = dati(a.partitaIva)
    const f = file(xmlFatturaRicevutaFake(d))
    const prova = await servizio.archivia(a.id, f, dalProvider('p-1', 'SANDBOX'))
    const daConfermare = {
      esito: 'DA_CONFERMARE',
      motivo: null,
      fatture: [{ id: prova.fatture[0].id, numero: '42', esito: 'DI_PROVA' }],
    }

    // Lo stesso file, e un altro file con la stessa fattura fra altre nuove.
    expect(await servizio.archivia(a.id, f, CARICAMENTO)).toMatchObject(daConfermare)
    const conNuova = file(lotto(d, ['41', '42']), 'lotto.xml')
    expect(await servizio.archivia(a.id, conNuova, CARICAMENTO)).toMatchObject(daConfermare)
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1 })
    expect((await fatture(a.id))[0]).toMatchObject({ ambiente: 'SANDBOX', daCaricamento: false })

    const conferma: OrigineArchiviazione = { tipo: 'CARICAMENTO', utenteId, confermaProva: true }
    expect((await servizio.archivia(a.id, f, conferma)).esito).toBe('ARCHIVIATO')
    expect((await fatture(a.id)).map(r => r.ambiente).sort()).toEqual(['SANDBOX', null])
    // Ora quella vera c'e': niente altra domanda.
    expect((await servizio.archivia(a.id, f, CARICAMENTO)).esito).toBe('GIA_PRESENTE')
    expect((await servizio.archivia(a.id, conNuova, CARICAMENTO)).esito).toBe('ARCHIVIATO')
  })

  it('una fattura di prova di un altra azienda non fa chiedere nulla', async () => {
    const [a, b] = [await azienda(), await azienda()]
    const prova = file(xmlFatturaRicevutaFake(dati(b.partitaIva)))
    await servizio.archivia(b.id, prova, dalProvider('p-1', 'SANDBOX'))
    const vera = file(xmlFatturaRicevutaFake(dati(a.partitaIva)))
    expect((await servizio.archivia(a.id, vera, CARICAMENTO)).esito).toBe('ARCHIVIATO')
  })

  it('un caricamento a mano non ha ambiente', async () => {
    const a = await azienda()
    await servizio.archivia(a.id, file(xmlFatturaRicevutaFake(dati(a.partitaIva))), CARICAMENTO)
    expect((await fatture(a.id))[0].ambiente).toBeNull()
  })

  it("lotto con un body già presente archivia solo l'altro", async () => {
    const a = await azienda()
    const d = dati(a.partitaIva)
    await servizio.archivia(a.id, file(xmlFatturaRicevutaFake(d)), CARICAMENTO)

    const esito = await servizio.archivia(a.id, file(lotto(d, ['42', '43'])), CARICAMENTO)

    expect(esito.esito).toBe('ARCHIVIATO')
    expect(esito.fatture.map(f => [f.numero, f.esito])).toEqual([
      ['42', 'GIA_PRESENTE'],
      ['43', 'NUOVA'],
    ])
    expect(await conteggi(a.id)).toEqual({ file: 2, fatture: 2 })
    expect((await fatture(a.id))[1].indiceBody).toBe(1)
  })

  it('lotto con due body uguali: una riga sola', async () => {
    const a = await azienda()
    const esito = await servizio.archivia(
      a.id,
      file(lotto(dati(a.partitaIva), ['7', '7'])),
      CARICAMENTO
    )
    expect(esito.fatture.map(f => f.esito)).toEqual(['NUOVA', 'GIA_PRESENTE'])
    expect(esito.fatture[1].id).toBe(esito.fatture[0].id)
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1 })
  })

  it('lotto con un body invalido rifiuta tutto il file', async () => {
    const a = await azienda()
    const esito = await servizio.archivia(
      a.id,
      file(lotto(dati(a.partitaIva), ['42', null])),
      CARICAMENTO
    )
    expect(esito).toEqual({
      nomeFile: 'IT01234567890_00001.xml',
      esito: 'RIFIUTATO',
      motivo: 'FILE_NON_VALIDO',
      motivi: ['body 2: numero mancante'],
      fatture: [],
    })
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it('un file di tipo non ammesso è rifiutato senza scritture', async () => {
    const a = await azienda()
    const esito = await servizio.archivia(
      a.id,
      file(xmlFatturaRicevutaFake(dati(a.partitaIva)), 'fattura.pdf'),
      CARICAMENTO
    )
    expect(esito).toMatchObject({ esito: 'RIFIUTATO', motivo: 'FILE_NON_VALIDO', fatture: [] })
    expect(esito.motivi).toHaveLength(1)
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it('cessionario diverso: rifiutata con messaggio chiaro', async () => {
    const a = await azienda()
    const altra = partitaIvaUnica()

    const esito = await servizio.archivia(
      a.id,
      file(xmlFatturaRicevutaFake(dati(altra))),
      CARICAMENTO
    )

    expect(esito).toMatchObject({ esito: 'RIFIUTATO', motivo: 'CESSIONARIO_DIVERSO', fatture: [] })
    expect(esito.motivi).toEqual([`La fattura è intestata a ${altra}, non a questa azienda`])
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it('azienda senza P.IVA né CF', async () => {
    const a = await azienda('', null)
    const esito = await servizio.archivia(
      a.id,
      file(xmlFatturaRicevutaFake(dati(partitaIvaUnica()))),
      CARICAMENTO
    )
    expect(esito).toMatchObject({
      esito: 'RIFIUTATO',
      motivo: 'AZIENDA_SENZA_IDENTITA_FISCALE',
      fatture: [],
    })
    expect(esito.motivi).toHaveLength(1)
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it('TD16 archiviata come le altre', async () => {
    const a = await azienda()
    const esito = await servizio.archivia(
      a.id,
      file(xmlFatturaRicevutaFake(dati(a.partitaIva, { tipo: 'TD16' }))),
      CARICAMENTO
    )
    expect(esito.fatture).toEqual([
      expect.objectContaining({ tipoDocumento: 'TD16', esito: 'NUOVA' }),
    ])
  })

  it('due archiviazioni concorrenti dello stesso file', async () => {
    const a = await azienda()
    const f = file(xmlFatturaRicevutaFake(dati(a.partitaIva)))

    const esiti = await Promise.all([
      servizio.archivia(a.id, f, CARICAMENTO),
      servizio.archivia(a.id, f, CARICAMENTO),
    ])

    expect(esiti.map(e => e.esito).sort()).toEqual(['ARCHIVIATO', 'GIA_PRESENTE'])
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1 })
  })

  it('la stessa fattura in xml e p7m in contemporanea: un solo file e una sola riga', async () => {
    const a = await azienda()
    const xml = xmlFatturaRicevutaFake(dati(a.partitaIva))

    const esiti = await Promise.all([
      servizio.archivia(a.id, file(xml), CARICAMENTO),
      servizio.archivia(a.id, file(p7m(xml), 'f.xml.p7m'), dalProvider('p-1')),
    ])

    expect(esiti.map(e => e.esito).sort()).toEqual(['ARCHIVIATO', 'GIA_PRESENTE'])
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1 })
    expect((await fatture(a.id))[0]).toMatchObject({ daProvider: true, daCaricamento: true })
  })

  it('stesso id del provider con un contenuto diverso: la fattura nuova ha il proprio file', async () => {
    const a = await azienda()
    const primo = xmlFatturaRicevutaFake(dati(a.partitaIva))
    const secondo = xmlFatturaRicevutaFake(dati(a.partitaIva, { numero: '43' }))
    await servizio.archivia(a.id, file(primo), dalProvider('p-1'))
    const avvisi = jest.spyOn(Logger.prototype, 'warn')

    const esito = await servizio.archivia(a.id, file(secondo), dalProvider('p-1'))
    const ripetuto = await servizio.archivia(a.id, file(secondo), dalProvider('p-1'))

    expect(esito.esito).toBe('ARCHIVIATO')
    expect(ripetuto.esito).toBe('GIA_PRESENTE')
    const sha = createHash('sha256').update(secondo).digest('hex')
    const nuova = (await fatture(a.id))[1]
    const suo = (await files(a.id)).find(f => f.id === nuova.fileId)!
    expect(suo).toMatchObject({ sha256: sha, origine: 'PROVIDER', idProvider: `sha:${sha}` })
    expect(await conteggi(a.id)).toEqual({ file: 2, fatture: 2 })
    const vecchio = (await files(a.id)).find(f => f.idProvider === 'p-1')!
    expect(avvisi.mock.calls).toEqual([
      [
        `Id del provider riusato con un altro contenuto (azienda ${a.id}, file ${vecchio.id}, nuovo file ${suo.id})`,
      ],
    ])
    avvisi.mockRestore()
  })

  it("un id del provider oltre 100 caratteri è salvato come impronta dell'id", async () => {
    const a = await azienda()
    const lungo = 'x'.repeat(101)
    await servizio.archivia(
      a.id,
      file(xmlFatturaRicevutaFake(dati(a.partitaIva))),
      dalProvider(lungo)
    )
    expect((await files(a.id))[0].idProvider).toBe(
      `sha:${createHash('sha256').update(lungo).digest('hex')}`
    )
  })

  const numeri = (quanti: number) => Array.from({ length: quanti }, (_, i) => `L${i}`)

  it('un lotto di 1000 fatture, il tetto, si archivia', async () => {
    const a = await azienda()
    expect(FATTURE_MASSIME_PER_FILE).toBe(1000)

    const esito = await servizio.archivia(
      a.id,
      file(lotto(dati(a.partitaIva), numeri(1000))),
      CARICAMENTO
    )

    expect(esito.esito).toBe('ARCHIVIATO')
    expect(await conteggi(a.id)).toEqual({ file: 1, fatture: 1000 })
  }, 90_000)

  it('un lotto di 1001 fatture è rifiutato senza scritture', async () => {
    const a = await azienda()
    const transazioni = jest.spyOn(app, '$transaction')

    const esito = await servizio.archivia(
      a.id,
      file(lotto(dati(a.partitaIva), numeri(1001))),
      CARICAMENTO
    )

    expect(esito).toMatchObject({
      esito: 'RIFIUTATO',
      motivo: 'FILE_NON_VALIDO',
      motivi: ['lotto con troppe fatture (massimo 1000)'],
      fatture: [],
    })
    expect(transazioni).not.toHaveBeenCalled()
    transazioni.mockRestore()
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it('un cessionario estero è indicato col paese', async () => {
    const a = await azienda()
    const xml = xmlFatturaRicevutaFake(dati('99999999999'))
      .toString('utf8')
      .replace(/(<CessionarioCommittente>.*?<IdPaese>)IT/s, (_, prima: string) => `${prima}FR`)

    const esito = await servizio.archivia(a.id, file(Buffer.from(xml)), CARICAMENTO)

    expect(esito.motivi).toEqual(['La fattura è intestata a FR99999999999, non a questa azienda'])
  })

  it('una chiave fiscale oltre 40 caratteri rifiuta il file senza scritture', async () => {
    const a = await azienda()
    // 28 «ß» stanno nell'IdCodice, ma in maiuscolo diventano 56 caratteri.
    const d = dati(a.partitaIva, { cedente: 'ß'.repeat(28) })

    const esito = await servizio.archivia(a.id, file(xmlFatturaRicevutaFake(d)), CARICAMENTO)

    expect(esito).toMatchObject({
      esito: 'RIFIUTATO',
      motivo: 'FILE_NON_VALIDO',
      motivi: ['identificativo fiscale non valido'],
    })
    expect(await conteggi(a.id)).toEqual({ file: 0, fatture: 0 })
  })

  it("un id del provider con caratteri di controllo è salvato come impronta dell'id", async () => {
    const a = await azienda()
    const id = 'p\u0000-1\n'
    await servizio.archivia(a.id, file(xmlFatturaRicevutaFake(dati(a.partitaIva))), dalProvider(id))
    expect((await files(a.id))[0].idProvider).toBe(
      `sha:${createHash('sha256').update(id).digest('hex')}`
    )
  })

  it("l'azienda B non vede né deduplica sulle fatture di A", async () => {
    const a = await azienda()
    const b = await azienda()
    await servizio.archivia(a.id, file(xmlFatturaRicevutaFake(dati(a.partitaIva))), CARICAMENTO)

    const esito = await servizio.archivia(
      b.id,
      file(xmlFatturaRicevutaFake(dati(b.partitaIva))),
      CARICAMENTO
    )

    expect(esito.esito).toBe('ARCHIVIATO')
    expect(esito.fatture[0].esito).toBe('NUOVA')
    const vistiDaB = await app.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${b.id}, true)`
      return tx.$queryRaw<{ tenant_id: string }[]>`
        SELECT tenant_id::text AS tenant_id FROM fatture_ricevute`
    })
    expect(vistiDaB).toEqual([{ tenant_id: b.id }])
  })
})
