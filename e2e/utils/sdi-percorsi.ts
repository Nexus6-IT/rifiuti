import { createHmac } from 'node:crypto'
import { expect } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import { creaAziendaDiTest, tokenAzienda, type AziendaDiTest } from './azienda-di-test'
import { impostaFatturazioneDa, registraViaApi, type Creato } from './legami-api'
import {
  anteprimaPronta,
  creaListinoLegami,
  definitivaCompleta,
  documentiDi,
  giornoItaliano,
  ok,
  periodoDiProva,
  type ListinoLegami,
} from './fatturazione-api'
import { partitaIvaCasualeValida } from './partita-iva'
import { getApiUrl } from './env'

/**
 * Preparazione e strumenti comuni degli e2e dei percorsi SDI completi (4.5f T3), col provider `fake`
 * in-process. L'esito del fake dipende dall'ultima cifra della partita IVA del cessionario (tabella
 * nel piano §4.1): qui si sceglie quella del cliente PRIMA della definitiva (la fotografia la copia
 * in quel momento). Le ricevute si consegnano con il webhook firmato come fa il provider.
 */

export const SEGRETO_WEBHOOK = 'segreto-webhook-e2e'

/** Partita IVA valida con una certa ultima cifra. */
export function partitaIvaConCifra(cifre: string): string {
  for (let i = 0; i < 2000; i++) {
    const p = partitaIvaCasualeValida()
    if (cifre.includes(p.slice(-1))) return p
  }
  throw new Error(`nessuna partita IVA valida con ultima cifra in ${cifre}`)
}

export interface PercorsoSdi {
  azienda: AziendaDiTest
  tok: { admin: string; operator: string }
  listino: ListinoLegami
  periodo: ReturnType<typeof periodoDiProva>
  tokenWebhook: string
}

export interface OpzioniPercorso {
  titolo: string
  /** Ultima cifra della partita IVA del cliente (esito del fake). */
  cifra: string
  /** Codice univoco ufficio di 6 caratteri: il documento diventa FPA12 (PA). */
  codiceDestinatarioPa?: string
  firmaDalProvider?: boolean
  /**
   * Ambiente della configurazione. Con `PRODUZIONE` (il fake lo ammette: lo rifiuta solo `NODE_ENV=production`)
   * uno scarto rende il documento annullabile; uno scarto di `SANDBOX` non dice nulla sul documento (4.5d).
   */
  ambiente?: 'SANDBOX' | 'PRODUZIONE'
}

/** Azienda ENTERPRISE con listino, un movimento fatturabile e la configurazione SDI `fake` con invio acceso. */
export async function preparaPercorsoSdi(
  owner: PrismaClient,
  creati: Creato[],
  o: OpzioniPercorso,
  /** Chiamata appena creata l'azienda: permette la pulizia anche se la preparazione poi fallisce. */
  siCreata?: (azienda: AziendaDiTest) => void
): Promise<PercorsoSdi> {
  const periodo = periodoDiProva()
  const azienda = await creaAziendaDiTest(owner, o.titolo, 'ENTERPRISE')
  siCreata?.(azienda)
  const tok = {
    admin: await tokenAzienda(azienda, 'admin'),
    operator: await tokenAzienda(azienda, 'operator'),
  }
  await owner.tenant.update({
    where: { id: azienda.tenantId },
    data: { civico: '10', reaNumber: '1234567' },
  })
  await ok('PUT', '/cedente-fatturazione', tok.admin, {
    regimeFiscale: 'RF01',
    reaUfficio: 'MI',
    statoLiquidazione: 'LN',
    versione: 0,
  })
  const listino = await creaListinoLegami(tok.admin, creati, { modalitaPagamento: 'MP01' })
  await impostaPartitaIvaCliente(owner, listino.clienteId, partitaIvaConCifra(o.cifra))
  if (o.codiceDestinatarioPa) {
    const n = await owner.$executeRawUnsafe(
      `UPDATE contratti_cliente SET codice_destinatario = $1 WHERE id = $2::uuid`,
      o.codiceDestinatarioPa,
      listino.contrattoId
    )
    expect(n, 'contratto del cliente PA').toBe(1)
  }
  await impostaFatturazioneDa(tok.admin, periodo.dal)
  const m = await registraViaApi(tok.admin, {
    kg: 20,
    legame: { azione: 'CONFERMA', clienteId: listino.clienteId },
  })
  expect(m.legameId, 'il movimento nasce con un legame').toBeTruthy()
  const n = await owner.$executeRawUnsafe(
    `UPDATE impostazioni_fatturazione SET definitive_attive = true WHERE tenant_id = $1::uuid`,
    azienda.tenantId
  )
  expect(n, 'riga delle impostazioni dell`azienda').toBe(1)

  const creata = await ok<{ versione: number; webhookToken?: string }>(
    'PUT',
    '/sdi/configurazione',
    tok.admin,
    {
      provider: 'fake',
      ambiente: o.ambiente ?? 'SANDBOX',
      segretoWebhook: SEGRETO_WEBHOOK,
      ...(o.firmaDalProvider ? { firmaDalProvider: true } : {}),
      versione: 0,
    }
  )
  expect(creata.webhookToken, 'il token del webhook si vede alla creazione').toBeTruthy()
  const verificata = await ok<{ esito: { ok: boolean }; configurazione: { versione: number } }>(
    'POST',
    '/sdi/configurazione/verifica',
    tok.admin,
    {}
  )
  expect(verificata.esito.ok, 'verifica del fake').toBe(true)
  await ok('PUT', '/sdi/configurazione/invio-attivo', tok.admin, {
    attivo: true,
    versione: verificata.configurazione.versione ?? creata.versione,
  })
  return { azienda, tok, listino, periodo, tokenWebhook: creata.webhookToken! }
}

export async function impostaPartitaIvaCliente(
  owner: PrismaClient,
  clienteId: string,
  partitaIva: string
): Promise<void> {
  await owner.$executeRawUnsafe(
    `UPDATE ditte SET partita_iva = $1 WHERE id = (SELECT ditta_id FROM clienti WHERE id = $2::uuid)`,
    partitaIva,
    clienteId
  )
}

/** Anteprima + definitiva del periodo; restituisce l'unico documento generato. */
export async function emettiDefinitiva(
  p: PercorsoSdi
): Promise<{ id: string; numeroTesto: string }> {
  const anteprima = await anteprimaPronta(p.tok.admin, p.periodo, giornoItaliano())
  expect(anteprima.documenti).toBe(1)
  await definitivaCompleta(p.tok.admin, anteprima)
  const [d] = (await documentiDi(p.tok.admin, anteprima.id)).elementi
  expect(d.stato).toBe('DEFINITIVO')
  return { id: d.id, numeroTesto: d.numeroTesto ?? '' }
}

/** Accoda l'invio via API (202). */
export async function accodaInvio(token: string, documentoId: string): Promise<void> {
  const r = await ok<{ accodate: unknown[]; saltate: unknown[] }>(
    'POST',
    '/documenti-fattura/invio-sdi',
    token,
    { ids: [documentoId], confermaSandbox: true }
  )
  expect(r.accodate, `invio accodato: ${JSON.stringify(r)}`).toHaveLength(1)
}

export interface NotificaWebhook {
  tipo: 'RC' | 'NS' | 'NE' | 'MC'
  esitoCommittente?: 'EC01' | 'EC02'
  codiciErrore?: string[]
}

/** Consegna una notifica come la consegnerebbe il provider: evento firmato HMAC sul webhook dell'azienda. */
export async function consegnaNotifica(
  p: PercorsoSdi,
  idProvider: string,
  n: NotificaWebhook
): Promise<void> {
  const corpo = Buffer.from(
    JSON.stringify({
      id: `evt-e2e-${n.tipo}-${idProvider}-${Date.now()}`,
      idProvider,
      notifica: {
        tipo: n.tipo,
        esitoCommittente: n.esitoCommittente ?? null,
        codiciErrore: n.codiciErrore ?? [],
        dataRicezioneSdi: new Date().toISOString(),
        idNotifica: `${idProvider}-${n.tipo}${n.esitoCommittente ? `-${n.esitoCommittente}` : ''}`,
      },
    })
  )
  const ts = Math.floor(Date.now() / 1000)
  const firma = createHmac('sha256', SEGRETO_WEBHOOK).update(`${ts}.`).update(corpo).digest('hex')
  const r = await fetch(`${getApiUrl()}/sdi/webhook/fake/${p.tokenWebhook}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sdi-signature': `t=${ts},v1=${firma}` },
    body: corpo,
  })
  expect(r.status, `webhook ${n.tipo}`).toBe(200)
}

export interface TrasmissioneDb {
  stato: string
  id_provider: string | null
}

/** Trasmissioni del documento dalla piu' vecchia alla piu' recente (client del proprietario, senza RLS). */
export function trasmissioniDi(
  owner: PrismaClient,
  documentoId: string
): Promise<TrasmissioneDb[]> {
  return owner.$queryRawUnsafe<TrasmissioneDb[]>(
    `SELECT stato::text, id_provider FROM trasmissioni_sdi WHERE documento_id = $1::uuid ORDER BY created_at ASC`,
    documentoId
  )
}

/** Notifiche registrate per il documento, in ordine di registrazione. */
export function notificheDi(
  owner: PrismaClient,
  documentoId: string
): Promise<{ tipo: string; esito_committente: string | null; codici_errore: string[] }[]> {
  return owner.$queryRawUnsafe(
    `SELECT n.tipo, n.esito_committente, n.codici_errore
       FROM notifiche_sdi n JOIN trasmissioni_sdi t ON t.id = n.trasmissione_id
      WHERE t.documento_id = $1::uuid ORDER BY n.created_at ASC, n.id ASC`,
    documentoId
  )
}

/**
 * Attende che l'ultima trasmissione del documento arrivi a uno degli stati, leggendo dal database con
 * il client del proprietario: nessuna richiesta HTTP, quindi nessun contributo al throttler per IP
 * (100/min condivisi con i browser degli altri worker, che sui 429 non riprovano).
 */
export async function attendiStatoSdi(
  owner: PrismaClient,
  documentoId: string,
  stati: string[],
  timeoutMs = 120_000
): Promise<void> {
  const fine = Date.now() + timeoutMs
  let ultimo = '(nessuna)'
  while (Date.now() < fine) {
    const t = await trasmissioniDi(owner, documentoId)
    ultimo = t[t.length - 1]?.stato ?? '(nessuna)'
    if (stati.includes(ultimo)) return
    await new Promise(res => setTimeout(res, 2_000))
  }
  throw new Error(
    `trasmissione di ${documentoId} non arrivata a ${stati.join('|')} (ultimo: ${ultimo})`
  )
}

/** Parte progressiva di un numero documento (ultimo gruppo di cifre di `numeroTesto`). */
export function progressivo(numeroTesto: string): number {
  const m = /(\d+)\D*$/.exec(numeroTesto)
  if (!m) throw new Error(`numero documento senza progressivo: «${numeroTesto}»`)
  return Number(m[1])
}
