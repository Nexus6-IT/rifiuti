const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { creaServer } = require('../src/app')
const { verificaFirma } = require('../src/firma')

const PIVA = '01234567890'
const SEGRETO = 'segreto-webhook'
const AUTH = { authorization: 'Bearer chiave-api' }
const XML = Buffer.from('<?xml version="1.0"?><a>Società \u0000\u00ff</a>', 'latin1')

async function ascolta(server) {
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${server.address().port}`
}

/** Fake avviato, con la P.IVA configurata su un ricevitore di webhook. */
async function scenario(t, { adesso = () => new Date() } = {}) {
  const ricevuti = []
  const rx = http.createServer((req, res) => {
    const pezzi = []
    req.on('data', c => pezzi.push(c))
    req.on('end', () => {
      ricevuti.push({ intestazioni: req.headers, corpo: Buffer.concat(pezzi) })
      res.end('{}')
    })
  })
  const rxUrl = await ascolta(rx)
  const fake = creaServer({ ritardoWebhookMs: 0, tentativiWebhook: 2, attesaRitentoMs: 5, adesso })
  const base = await ascolta(fake.server)
  t.after(async () => {
    await fake.chiudi()
    rx.close()
  })
  await fetch(`${base}/v1/configurazioni/${PIVA}`, {
    method: 'PUT',
    headers: AUTH,
    body: JSON.stringify({ webhookUrl: rxUrl + '/h', segreto: SEGRETO }),
  })
  const registra = corpo =>
    fetch(`${base}/__fattura-ricevuta`, { method: 'POST', body: JSON.stringify(corpo) })
  const elenco = (dal, al) =>
    fetch(`${base}/v1/fatture-ricevute?dal=${dal}&al=${al}`, { headers: AUTH })
  return { fake, base, ricevuti, registra, elenco }
}

const fattura = {
  piva: PIVA,
  nomeFile: 'IT09876543210_00001.xml',
  xmlBase64: XML.toString('base64'),
}
const orologio = () => new Date('2026-12-01T10:00:00.000Z')

test('registrazione: compare nell elenco dell intervallo [dal, al) e non in uno precedente', async t => {
  const s = await scenario(t, { adesso: orologio })
  const r = await s.registra(fattura)
  assert.equal(r.status, 201)
  const { idProvider } = await r.json()
  const dentro = await s.elenco('2026-12-01T10:00:00Z', '2026-12-02T00:00:00Z')
  assert.equal(dentro.status, 200)
  assert.deepEqual(await dentro.json(), [
    { idProvider, nomeFile: fattura.nomeFile, ricevutaIl: '2026-12-01T10:00:00.000Z' },
  ])
  const prima = await s.elenco('2026-11-30T00:00:00Z', '2026-12-01T10:00:00Z')
  assert.deepEqual(await prima.json(), [])
})

test('elenco: intervallo mancante o non valido 400, senza chiave 401', async t => {
  const s = await scenario(t)
  assert.equal((await s.elenco('boh', '2026-12-02T00:00:00Z')).status, 400)
  assert.equal((await fetch(`${s.base}/v1/fatture-ricevute`, { headers: AUTH })).status, 400)
  assert.equal((await fetch(`${s.base}/v1/fatture-ricevute`)).status, 401)
})

test('scarico del file: byte identici a xmlBase64; id sconosciuto 404', async t => {
  const s = await scenario(t)
  const { idProvider } = await (await s.registra(fattura)).json()
  const r = await fetch(`${s.base}/v1/fatture-ricevute/${idProvider}/file`, { headers: AUTH })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), XML)
  const no = await fetch(`${s.base}/v1/fatture-ricevute/boh/file`, { headers: AUTH })
  assert.equal(no.status, 404)
  assert.deepEqual(await no.json(), { codice: 'NON_TROVATO' })
  assert.equal((await fetch(`${s.base}/v1/fatture-ricevute/${idProvider}/file`)).status, 401)
})

test('webhook firmato con la forma attesa dal backend', async t => {
  const s = await scenario(t)
  const { idProvider } = await (await s.registra(fattura)).json()
  const fine = Date.now() + 2000
  while (s.ricevuti.length === 0 && Date.now() < fine) await new Promise(r => setTimeout(r, 10))
  assert.equal(s.ricevuti.length, 1)
  const w = s.ricevuti[0]
  assert.equal(verificaFirma(w.intestazioni['x-sdi-signature'], w.corpo, SEGRETO, new Date()), 'OK')
  assert.deepEqual(JSON.parse(w.corpo.toString()), {
    id: 'evt-ric-1',
    fatturaRicevuta: { idProvider, nomeFile: fattura.nomeFile },
  })
})

test('corpo incompleto: 400 e nulla registrato', async t => {
  const s = await scenario(t)
  for (const corpo of [
    { ...fattura, piva: '123' },
    { ...fattura, nomeFile: '' },
    { ...fattura, xmlBase64: undefined },
    null,
  ]) {
    assert.equal((await s.registra(corpo)).status, 400)
  }
  assert.deepEqual(await (await s.elenco('2000-01-01', '2100-01-01')).json(), [])
})

test('__reset svuota anche le ricevute', async t => {
  const s = await scenario(t)
  const { idProvider } = await (await s.registra(fattura)).json()
  await fetch(`${s.base}/__reset`, { method: 'POST' })
  assert.deepEqual(await (await s.elenco('2000-01-01', '2100-01-01')).json(), [])
  const r = await fetch(`${s.base}/v1/fatture-ricevute/${idProvider}/file`, { headers: AUTH })
  assert.equal(r.status, 404)
})
