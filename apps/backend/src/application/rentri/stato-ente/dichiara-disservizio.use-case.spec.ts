import * as fs from 'fs'
import * as path from 'path'
import { ConflictException } from '@nestjs/common'
import { AZIENDA_PIATTAFORMA_ID } from '../../../core/context/azienda-piattaforma'
import {
  AZIONE_AUDIT_DICHIARAZIONE,
  DichiaraDisservizioUseCase,
} from './dichiara-disservizio.use-case'

const T = new Date('2026-12-09T10:00:00Z')
const MOTIVO = 'Avviso ufficiale del 9 dicembre sul sito del RENTRI'

function crea(ultimi: Record<string, any> = {}, lockOccupato = false) {
  const inseriti: any[] = []
  const eventi: any = {
    ultimoPerServizio: jest.fn(async (s: string) => ultimi[s] ?? null),
    inserisci: jest.fn(async (e: any) => {
      inseriti.push(e)
      return { id: `ev-${inseriti.length}`, ...e }
    }),
  }
  const stato: any = {
    conLockValutazione: jest.fn(async (fn: () => Promise<unknown>) => (lockOccupato ? null : fn())),
    avvisaSeNonDisponibile: jest.fn(async () => undefined),
    orologio: () => T,
  }
  const disp: any = { scriviStato: jest.fn(async () => undefined) }
  const salvati: any[] = []
  const audit: any = {
    add: jest.fn(
      async (nome: string, corpo: any, opzioni: any) =>
        void salvati.push({ nome, ...corpo.data, corpo, opzioni })
    ),
  }
  return {
    uc: new DichiaraDisservizioUseCase(stato, eventi, disp, audit),
    inseriti,
    stato,
    disp,
    audit,
    salvati,
  }
}

describe('DichiaraDisservizioUseCase', () => {
  it('scrive stato (col precedente) ed evento DICHIARAZIONE con utente e motivo, e avvisa', async () => {
    const { uc, inseriti, disp, stato } = crea()
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      motivo: ` ${MOTIVO}\n`,
      utenteId: 'su-1',
    })
    expect(disp.scriviStato).toHaveBeenCalledWith('FORMULARI', 'NON_DISPONIBILE', T, 'SCONOSCIUTO')
    expect(inseriti[0]).toMatchObject({
      servizio: 'FORMULARI',
      statoDa: 'SCONOSCIUTO',
      statoA: 'NON_DISPONIBILE',
      fonte: 'DICHIARAZIONE',
      dichiaratoDa: 'su-1',
      riepilogo: { dichiarazione: true, motivo: MOTIVO },
      createdAt: T,
    })
    expect(inseriti[0].messaggioEnte).toBeUndefined()
    expect(stato.avvisaSeNonDisponibile).toHaveBeenCalledTimes(1)
    expect(esiti[0]).toMatchObject({ esito: 'TRANSIZIONE' })
  })

  it('il motivo e obbligatorio (almeno 10 caratteri): nessuna scrittura', async () => {
    const { uc, inseriti, disp } = crea()
    await expect(
      uc.execute({ stato: 'NON_DISPONIBILE', motivo: '  corto ', utenteId: 'u' })
    ).rejects.toBeInstanceOf(ConflictException)
    expect(inseriti).toHaveLength(0)
    expect(disp.scriviStato).not.toHaveBeenCalled()
  })

  it('senza servizi vale per tutti e sei', async () => {
    const { uc, inseriti } = crea()
    await uc.execute({ stato: 'NON_DISPONIBILE', motivo: MOTIVO, utenteId: 'u' })
    expect(inseriti).toHaveLength(6)
  })

  it('servizio gia NON_DISPONIBILE: GIA_IN_STATO, nessun evento, ma audit lo stesso', async () => {
    const { uc, inseriti, salvati } = crea({
      FORMULARI: { statoA: 'NON_DISPONIBILE', fonte: 'PASSIVO' },
    })
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      motivo: MOTIVO,
      utenteId: 'su-1',
    })
    expect(inseriti).toHaveLength(0)
    expect(esiti[0]).toMatchObject({ esito: 'GIA_IN_STATO', evento: null })
    expect(salvati).toHaveLength(1)
    expect(salvati[0].actionAttempted).toContain('FORMULARI=G')
  })

  it('REVOCA di un disservizio dichiarato: stato SCONOSCIUTO (non OPERATIVO), nessun avviso', async () => {
    const { uc, inseriti, disp } = crea({
      FORMULARI: { statoA: 'NON_DISPONIBILE', fonte: 'DICHIARAZIONE' },
    })
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'REVOCA',
      motivo: 'Il RENTRI ha comunicato la fine del disservizio',
      utenteId: 'su-1',
    })
    expect(disp.scriviStato).toHaveBeenCalledWith('FORMULARI', 'SCONOSCIUTO', T, 'NON_DISPONIBILE')
    expect(inseriti[0]).toMatchObject({
      statoDa: 'NON_DISPONIBILE',
      statoA: 'SCONOSCIUTO',
      fonte: 'DICHIARAZIONE',
    })
    expect(esiti[0].esito).toBe('TRANSIZIONE')
  })

  it('REVOCA di un disservizio non dichiarato (rilevato) o di un servizio operativo: GIA_IN_STATO', async () => {
    const { uc, inseriti } = crea({ FORMULARI: { statoA: 'NON_DISPONIBILE', fonte: 'SONDA' } })
    const esiti = await uc.execute({
      servizi: ['FORMULARI', 'CODIFICHE'],
      stato: 'REVOCA',
      motivo: MOTIVO,
      utenteId: 'u',
    })
    expect(inseriti).toHaveLength(0)
    expect(esiti.map(e => e.esito)).toEqual(['GIA_IN_STATO', 'GIA_IN_STATO'])
  })

  it('audit generale: accoda il job permission-check sulla coda audit-logging (chi, azione, esito, motivo)', async () => {
    const { uc, salvati } = crea()
    await uc.execute({
      servizi: ['FORMULARI', 'CA_RENTRI'],
      stato: 'NON_DISPONIBILE',
      motivo: MOTIVO,
      utenteId: 'su-9',
    })
    expect(salvati).toHaveLength(1)
    expect(salvati[0]).toMatchObject({
      nome: 'permission-check',
      userId: 'su-9',
      tenantId: AZIENDA_PIATTAFORMA_ID,
      resourceType: 'rentri-stato-ente',
      decision: 'ALLOW',
      timestamp: T.toISOString(),
    })
    expect(salvati[0].corpo.type).toBe('permission-check')
    expect(salvati[0].actionAttempted).toContain(AZIONE_AUDIT_DICHIARAZIONE)
    expect(salvati[0].actionAttempted).toContain('FORMULARI=T,CA_RENTRI=T')
    expect(salvati[0].actionAttempted).toContain(MOTIVO)
    expect(salvati[0].actionAttempted.length).toBeLessThanOrEqual(255)
    expect(salvati[0].opzioni).toMatchObject({ attempts: 3 })
  })

  it('K5 non scrive mai direttamente sull audit: nessun repository ne entity di audit nel codice', () => {
    const cartella = __dirname
    const sorgenti = fs
      .readdirSync(cartella)
      .filter(f => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .map(f => fs.readFileSync(path.join(cartella, f), 'utf8'))
      .join('\n')
    expect(sorgenti).not.toMatch(/PermissionAuditLog|permissionAuditLog|AuditLogRepository/)
  })

  it('un errore dell accodamento non annulla la dichiarazione', async () => {
    const { uc, audit } = crea()
    audit.add.mockRejectedValueOnce(new Error('redis'))
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      motivo: MOTIVO,
      utenteId: 'u',
    })
    expect(esiti[0].esito).toBe('TRANSIZIONE')
  })

  it('valutazione in corso: 409, nessuna scrittura e nessun audit', async () => {
    const { uc, inseriti, salvati } = crea({}, true)
    await expect(
      uc.execute({ stato: 'NON_DISPONIBILE', motivo: MOTIVO, utenteId: 'u' })
    ).rejects.toBeInstanceOf(ConflictException)
    expect(inseriti).toHaveLength(0)
    expect(salvati).toHaveLength(0)
  })

  it('insert guardato (stessa transizione di un altro): GIA_IN_STATO', async () => {
    const { uc } = crea()
    ;(uc as any).eventi.inserisci.mockResolvedValueOnce(null)
    const esiti = await uc.execute({
      servizi: ['FORMULARI'],
      stato: 'NON_DISPONIBILE',
      motivo: MOTIVO,
      utenteId: 'u',
    })
    expect(esiti[0].esito).toBe('GIA_IN_STATO')
  })

  it('Redis non risponde: l errore si propaga e non resta nessun evento', async () => {
    const { uc, inseriti, disp } = crea()
    disp.scriviStato.mockRejectedValueOnce(new Error('timeout'))
    await expect(
      uc.execute({
        servizi: ['FORMULARI'],
        stato: 'NON_DISPONIBILE',
        motivo: MOTIVO,
        utenteId: 'u',
      })
    ).rejects.toThrow('timeout')
    expect(inseriti).toHaveLength(0)
  })
})
