/**
 * Sonda di salute `conservazione-pacchetti` (C9) contro un Postgres reale, COME `wasteflow_sistema` (BYPASSRLS):
 * conteggi giusti su tutte le aziende, ANNULLATO e pacchetti dell'altro ambiente fuori, un RIFIUTATO gia' sostituito
 * non conta, nessun dato di contenuto nel testo. Il database puo' contenere altri pacchetti (altre suite): si confrontano
 * i conteggi prima e dopo.
 */
import { PrismaClient } from '@prisma/client'
import { clientComeRuolo, urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { Test } from '@nestjs/testing'
import type { StatoPacchetto } from '../../domain/conservazione/codici'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { creaAziendaRegistro, creaEsportazione } from '../../test-support/conservazione-di-test'
import { EvidenzeDbService } from '../admin/system-health/evidenze-db.service'
import { PreparaPacchettiService, VERIFICA_MODULO_CONSERVAZIONE } from './prepara-pacchetti.service'
import { RiprovaPacchettoService } from './riprova-pacchetto.service'

interface Conteggi {
  incerti: number
  errori: number
  rifiutati: number
  fermi: number
  daGestire: number
}

const leggiNota = (testo: string): number => Number(/(\d+) da gestire a mano/.exec(testo)?.[1] ?? 0)

describe('Sonda conservazione-pacchetti — Postgres reale, ruolo wasteflow_sistema', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const sistema = clientComeRuolo(
    'wasteflow_sistema',
    process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
    urlProprietario
  )
  let app: PrismaService
  let prepara: PreparaPacchettiService
  let riprova: RiprovaPacchettoService
  let sonda: EvidenzeDbService
  const tenantCreati: string[] = []

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    const modulo = await Test.createTestingModule({
      providers: [
        PreparaPacchettiService,
        RiprovaPacchettoService,
        { provide: PrismaService, useValue: app },
        { provide: VERIFICA_MODULO_CONSERVAZIONE, useValue: { attivo: async () => true } },
      ],
    }).compile()
    prepara = modulo.get(PreparaPacchettiService)
    riprova = modulo.get(RiprovaPacchettoService)
    sonda = new EvidenzeDbService(sistema as never)
  })
  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await sistema.$disconnect()
    await owner.$disconnect()
  })

  /** Conteggi letti dal testo della sonda (che li riporta solo se > 0 in totale). */
  async function leggi(): Promise<{ conteggi: Conteggi; testo: string }> {
    try {
      const testo = await sonda.verificaPacchettiConservazione()
      return {
        conteggi: { incerti: 0, errori: 0, rifiutati: 0, fermi: 0, daGestire: leggiNota(testo) },
        testo,
      }
    } catch (e) {
      const testo = (e as Error).message
      const m =
        /: (\d+) incerti da oltre un'ora, (\d+) in errore di versamento, (\d+) rifiutati, (\d+) in versamento/.exec(
          testo
        )
      if (!m) throw e
      return {
        conteggi: {
          incerti: +m[1],
          errori: +m[2],
          rifiutati: +m[3],
          fermi: +m[4],
          daGestire: leggiNota(testo),
        },
        testo,
      }
    }
  }

  async function nuovoPacchetto(ambiente = 'TEST'): Promise<{ id: string; tenantId: string }> {
    const s = await creaAziendaRegistro(owner, { annotazioni: 3, config: { ambiente } })
    tenantCreati.push(s.tenantId)
    await creaEsportazione(owner, s)
    const e = await prepara.preparaAzienda(s.tenantId, { creatoDa: null })
    return { id: e.pacchetti[0].id, tenantId: s.tenantId }
  }

  const PERCORSO: Record<string, StatoPacchetto[]> = {
    INCERTO: ['IN_VERSAMENTO', 'INCERTO'],
    IN_VERSAMENTO: ['IN_VERSAMENTO'],
    RIFIUTATO: ['IN_VERSAMENTO', 'RIFIUTATO'],
    ERRORE_VERSAMENTO: ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
    ANNULLATO: ['ANNULLATO'],
  }
  async function portaA(
    id: string,
    stato: keyof typeof PERCORSO,
    minutiFa = 0,
    codiceErrore = 'E_PROVA'
  ) {
    for (const a of PERCORSO[stato]) {
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = $2::stato_pacchetto_conservazione,
           motivo_annullamento = CASE WHEN $2 = 'ANNULLATO' THEN 'MANUALE' ELSE motivo_annullamento END,
           ultimo_errore_codice = CASE WHEN $2 IN ('RIFIUTATO','ERRORE_VERSAMENTO') THEN $3 ELSE ultimo_errore_codice END
         WHERE id = $1::uuid`,
        id,
        a,
        codiceErrore
      )
      // l'evento di ingresso nello stato, all'istante `minutiFa` (come C6)
      await owner.$executeRawUnsafe(
        `INSERT INTO eventi_pacchetto_conservazione (tenant_id, pacchetto_id, tipo, stato_a, creato_il)
         SELECT tenant_id, id, CASE $2 WHEN 'INCERTO' THEN 'INCERTO' WHEN 'IN_VERSAMENTO' THEN 'PRENOTATO'
                  WHEN 'RIFIUTATO' THEN 'RIFIUTATO' WHEN 'ERRORE_VERSAMENTO' THEN 'ERRORE' ELSE 'ANNULLATO' END,
                $2::stato_pacchetto_conservazione, now() - make_interval(mins => $3::int)
           FROM pacchetti_conservazione WHERE id = $1::uuid`,
        id,
        a,
        minutiFa
      )
    }
    // la riconciliazione tocca la riga: updated_at = adesso, senza cambiare stato
    await owner.$executeRawUnsafe(
      `UPDATE pacchetti_conservazione
          SET updated_at = now(),
              prenotato_il = CASE WHEN stato = 'IN_VERSAMENTO' THEN now() - make_interval(mins => $2::int) ELSE prenotato_il END
        WHERE id = $1::uuid`,
      id,
      minutiFa
    )
  }

  it('conta INCERTO, ERRORE_VERSAMENTO e RIFIUTATO, e gli IN_VERSAMENTO fermi da oltre 15 minuti', async () => {
    const prima = (await leggi()).conteggi
    await portaA((await nuovoPacchetto()).id, 'INCERTO', 90)
    await portaA((await nuovoPacchetto()).id, 'INCERTO', 30)
    await portaA((await nuovoPacchetto()).id, 'ERRORE_VERSAMENTO')
    await portaA((await nuovoPacchetto()).id, 'RIFIUTATO')
    await portaA((await nuovoPacchetto()).id, 'IN_VERSAMENTO', 16)
    await portaA((await nuovoPacchetto()).id, 'IN_VERSAMENTO', 5)
    const { conteggi, testo } = await leggi()
    expect(conteggi).toEqual({
      incerti: prima.incerti + 1,
      errori: prima.errori + 1,
      rifiutati: prima.rifiutati + 1,
      fermi: prima.fermi + 1,
      daGestire: prima.daGestire,
    })
    expect(testo).toMatch(/^Pacchetti di conservazione in difficolta: /)
  })

  it('ANNULLATO e pacchetti dell altro ambiente non contano', async () => {
    const prima = (await leggi()).conteggi
    await portaA((await nuovoPacchetto()).id, 'ANNULLATO')
    const altro = await nuovoPacchetto('TEST')
    await portaA(altro.id, 'ERRORE_VERSAMENTO')
    await owner.$executeRawUnsafe(
      `UPDATE configurazioni_conservazione SET ambiente = 'PRODUZIONE' WHERE tenant_id = $1::uuid`,
      altro.tenantId
    )
    expect((await leggi()).conteggi).toEqual(prima)
  })

  it('un RIFIUTATO o ERRORE_VERSAMENTO annullato dalla riconciliazione (SORGENTE_SUPERATA, TIPO_DISATTIVATO) non conta', async () => {
    const prima = (await leggi()).conteggi
    for (const [da, motivo] of [
      ['RIFIUTATO', 'SORGENTE_SUPERATA'],
      ['RIFIUTATO', 'TIPO_DISATTIVATO'],
      ['ERRORE_VERSAMENTO', 'SORGENTE_SUPERATA'],
      ['ERRORE_VERSAMENTO', 'TIPO_DISATTIVATO'],
    ] as const) {
      const p = await nuovoPacchetto()
      await portaA(p.id, da)
      await owner.$executeRawUnsafe(
        `UPDATE pacchetti_conservazione SET stato = 'ANNULLATO', motivo_annullamento = $2 WHERE id = $1::uuid`,
        p.id,
        motivo
      )
    }
    expect((await leggi()).conteggi).toEqual(prima)
  })

  it('un RIFIUTATO sostituito da «Riprova» non conta piu: resta solo la versione nuova (DA_VERSARE)', async () => {
    const prima = (await leggi()).conteggi
    const p = await nuovoPacchetto()
    await portaA(p.id, 'RIFIUTATO')
    expect((await leggi()).conteggi.rifiutati).toBe(prima.rifiutati + 1)
    const [{ id: utente }] = await owner.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id::text FROM users WHERE tenant_id = $1::uuid LIMIT 1`,
      p.tenantId
    )
    await riprova.riprova(p.tenantId, utente, p.id)
    expect((await leggi()).conteggi).toEqual(prima)
  })

  it('il testo riporta solo conteggi: nessun id, chiave o nome', async () => {
    await portaA((await nuovoPacchetto()).id, 'ERRORE_VERSAMENTO')
    const { testo } = await leggi()
    expect(testo).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
    expect(testo).not.toMatch(/REGISTRO:|FIR:|FATTURA:/)
  })

  it('ERRORE_VERSAMENTO per SORGENTE_ALTERATA: «da gestire», non un guasto (la voce non resta rossa per sempre)', async () => {
    const prima = (await leggi()).conteggi
    await portaA((await nuovoPacchetto()).id, 'ERRORE_VERSAMENTO', 0, 'SORGENTE_ALTERATA')
    const { conteggi } = await leggi()
    expect(conteggi.errori).toBe(prima.errori)
    expect(conteggi.daGestire).toBe(prima.daGestire + 1)
  })
})
