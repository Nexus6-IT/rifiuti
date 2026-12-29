/**
 * Ricollegamento delle copie cartacee senza FIR (pila 20) su Postgres reale, COME `wasteflow_sistema` (il ruolo della
 * CLI). La verifica passa dalla connessione in sola lettura imposta dal database. Dati sintetici, nessuna rete.
 */
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../infrastructure/database/client-come-ruolo'
import { eDatabaseDiTestLocale } from '../../test-support/database-di-test'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55901/wasteflow_ci?schema=public'
const urlApp = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)
const urlSistema = urlComeRuolo(
  'wasteflow_sistema',
  process.env.DB_SISTEMA_PASSWORD ?? 'wasteflow_sistema_dev',
  urlProprietario
)

import { main } from '../../cli/ricollega-copie-cartacee'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'
import { apriLetturaSolaLettura } from '../fir/censimento-sola-lettura'
import { leggiArgomenti, ricollegaCopieCartacee } from './ricollega-copie-cartacee'

const REG = '11111111-1111-4111-8111-111111111111'

describe('ricollega-copie-cartacee: Postgres reale', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  const sistema = new PrismaClient({ datasourceUrl: urlSistema })
  const creati: string[] = []

  async function azienda(): Promise<{ tenantId: string; userId: string }> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Ricollega SRL', country: 'IT' },
    })
    creati.push(t.id)
    const k = randomUUID()
    const u = await owner.user.create({
      data: {
        tenantId: t.id,
        keycloakId: `kc-ric-${k}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `ric-${k}@example.com`,
        role: 'ADMIN',
      },
    })
    return { tenantId: t.id, userId: u.id }
  }

  type Az = Awaited<ReturnType<typeof azienda>>

  async function fir(az: Az, o: { vidimato?: string; numeroEnte?: string } = {}): Promise<string> {
    const f = FIR.create({
      produttoreId: REG,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: REG,
      destinatarioId: REG,
      tenantId: az.tenantId,
      creatoDaUserId: az.userId,
    } as never)
    await new FIRPrismaRepository(owner as never, owner as never).save(f)
    if (o.numeroEnte) {
      await owner.fIR.update({ where: { id: f.id }, data: { rentriNumeroFir: o.numeroEnte } })
    }
    if (o.vidimato) {
      await owner.rentriNumeroVidimato.create({
        data: {
          tenantId: az.tenantId,
          numIscrSito: 'OP0001P3A000001-MI0001',
          codiceBlocco: `B${randomUUID().slice(0, 8)}`,
          progressivo: 1,
          numeroFir: o.vidimato,
          qrCodeBytes: 'AAAA',
          stato: 'USATO',
          firId: f.id,
          dataVidimazione: new Date(),
          dataConsumo: new Date(),
        },
      })
    }
    return f.id
  }

  const copia = async (az: Az, numeroFir: string, firId: string | null = null) =>
    (
      await owner.firCopiaCartaceaRentri.create({
        data: {
          tenantId: az.tenantId,
          firId,
          numeroFir,
          verso: 'CARICATA',
          ruolo: 'TRASPORTATORE',
          stato: 'CARICATA',
          identificativoEnte: `ente-${randomUUID()}`,
        },
      })
    ).id
  const firDi = async (id: string) =>
    (await owner.firCopiaCartaceaRentri.findUniqueOrThrow({ where: { id } })).firId

  /** Un'azienda con tutti i casi: ricollegabili (2), altrui, agganciato altrove, ambiguo, sconosciuto. */
  async function scenario() {
    const az = await azienda()
    const altra = await azienda()
    const continuita = await fir(az, { vidimato: 'AAAA 000001/BC' })
    const digitale = await fir(az, { numeroEnte: 'AAAA000002BC' })
    await fir(altra, { vidimato: 'AAAA000003BC' })
    await fir(az, { vidimato: 'AAAA000004BC', numeroEnte: 'BBBB000004BC' })
    const copie = {
      continuita: await copia(az, 'AAAA000001BC'),
      digitale: await copia(az, 'AAAA000002BC'),
      altraAzienda: await copia(az, 'AAAA000003BC'),
      agganciatoAltrove: await copia(az, 'AAAA000004BC'),
      sconosciuto: await copia(az, 'AAAA000005BC'),
      giaCollegata: await copia(az, 'AAAA000001BC', digitale),
    }
    return { az, continuita, digitale, copie }
  }

  const soloDi = (r: Awaited<ReturnType<typeof ricollegaCopieCartacee>>, tenantId: string) =>
    Object.fromEntries(r.righe.filter(x => x.tenantId === tenantId).map(x => [x.copiaId, x]))

  beforeAll(() => {
    expect(eDatabaseDiTestLocale(urlProprietario)).toBe(true)
  })

  afterAll(async () => {
    if (creati.length > 0) await cancellaAziendeDiProva(owner, creati)
    await owner.$disconnect()
    await sistema.$disconnect()
  })

  it('verifica: dice cosa farebbe, su una connessione che non puo scrivere, e non scrive', async () => {
    const s = await scenario()
    const lettura = await apriLetturaSolaLettura(urlSistema)
    try {
      const righe = soloDi(
        await ricollegaCopieCartacee({ db: lettura, applica: false }),
        s.az.tenantId
      )
      expect(Object.keys(righe)).toHaveLength(5)
      expect(righe[s.copie.continuita]).toMatchObject({
        esito: 'DA_RICOLLEGARE',
        firId: s.continuita,
      })
      expect(righe[s.copie.digitale]).toMatchObject({ esito: 'DA_RICOLLEGARE', firId: s.digitale })
      for (const k of ['altraAzienda', 'agganciatoAltrove', 'sconosciuto'] as const) {
        expect(righe[s.copie[k]]).toMatchObject({ esito: 'NESSUN_FIR', firId: null })
      }
      // Anche chiedendo di applicare, il database rifiuta: la riga va in errore e resta com'era.
      const forzata = await ricollegaCopieCartacee({ db: lettura, applica: true })
      expect(soloDi(forzata, s.az.tenantId)[s.copie.continuita].esito).toBe('ERRORE')
    } finally {
      await lettura.$disconnect()
    }
    expect(await firDi(s.copie.continuita)).toBeNull()
  })

  it('applica: ricollega solo le certe, non tocca le altre, ed e ripetibile', async () => {
    const s = await scenario()
    const righe = soloDi(
      await ricollegaCopieCartacee({ db: sistema, applica: true }),
      s.az.tenantId
    )
    expect(righe[s.copie.continuita].esito).toBe('RICOLLEGATA')
    expect(await firDi(s.copie.continuita)).toBe(s.continuita)
    expect(await firDi(s.copie.digitale)).toBe(s.digitale)
    expect(await firDi(s.copie.giaCollegata)).toBe(s.digitale)
    for (const k of ['altraAzienda', 'agganciatoAltrove', 'sconosciuto'] as const) {
      expect(await firDi(s.copie[k])).toBeNull()
    }
    const dopo = await ricollegaCopieCartacee({ db: sistema, applica: true })
    expect(dopo.riepilogo.RICOLLEGATA).toBeUndefined()
  })

  it('applica: consegna l elenco dei candidati prima di scrivere; se non si salva, non scrive nulla', async () => {
    const s = await scenario()
    let visti: Array<{ copiaId: string; esito: string; firId: string | null }> = []
    await expect(
      ricollegaCopieCartacee({
        db: sistema,
        applica: true,
        primaDiScrivere: async r => {
          visti = r.righe
          throw new Error('disco pieno')
        },
      })
    ).rejects.toThrow('disco pieno')
    expect(visti.find(v => v.copiaId === s.copie.continuita)).toMatchObject({
      esito: 'DA_RICOLLEGARE',
      firId: s.continuita,
    })
    expect(await firDi(s.copie.continuita)).toBeNull()
  })

  it('lo stesso numero consumato da due FIR e ambiguo: non si tocca', async () => {
    const az = await azienda()
    await fir(az, { vidimato: 'CCCC000001BC' })
    await fir(az, { vidimato: 'CCCC 000001 BC' })
    const id = await copia(az, 'CCCC000001BC')
    const r = await ricollegaCopieCartacee({ db: sistema, applica: true })
    expect(soloDi(r, az.tenantId)[id]).toMatchObject({ esito: 'PIU_FIR', firId: null })
    expect(await firDi(id)).toBeNull()
  })

  it('con un ruolo soggetto alla RLS si ferma invece di dire che e tutto a posto', async () => {
    const app = new PrismaClient({ datasourceUrl: urlApp })
    try {
      await expect(ricollegaCopieCartacee({ db: app, applica: false })).rejects.toThrow(
        /plausibilita/
      )
    } finally {
      await app.$disconnect()
    }
  })

  describe('linea di comando', () => {
    const originale = process.env.DATABASE_URL
    const cartella = fs.mkdtempSync(path.join(os.tmpdir(), 'ricollega-'))
    let righe: string[] = []
    beforeEach(() => {
      righe = []
      jest.spyOn(console, 'log').mockImplementation(r => void righe.push(String(r)))
      jest.spyOn(console, 'error').mockImplementation(r => void righe.push(String(r)))
    })
    afterEach(() => {
      jest.restoreAllMocks()
      process.env.DATABASE_URL = originale
    })
    afterAll(() => fs.rmSync(cartella, { recursive: true, force: true }))

    it('senza argomenti verifica e basta; in uscita solo conteggi', async () => {
      const s = await scenario()
      process.env.DATABASE_URL = urlSistema
      expect(await main([])).toBe(0)
      expect(righe[0]).toMatch(/^VERIFICA \(nessuna scrittura\)/)
      expect(righe.join('\n')).not.toMatch(/AAAA|Ricollega SRL/)
      expect(await firDi(s.copie.continuita)).toBeNull()
    })

    it('con --applica scrive e lascia il rapporto riservato con gli id', async () => {
      const s = await scenario()
      process.env.DATABASE_URL = urlSistema
      const file = path.join(cartella, 'applica.json')
      expect(await main(['--applica', `--rapporto=${file}`])).toBe(0)
      expect(await firDi(s.copie.continuita)).toBe(s.continuita)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      const testo = fs.readFileSync(file, 'utf8')
      expect(testo).toContain(s.copie.continuita)
      expect(testo).not.toMatch(/AAAA|Ricollega SRL/)
    })

    it('un altro ruolo del database o un uso errato: codice 64, nessuna scrittura', async () => {
      process.env.DATABASE_URL = urlApp
      expect(await main(['--verifica'])).toBe(64)
      expect(await main(['--applica'])).toBe(64)
    })
  })

  it('argomenti: verifica di default, applica solo esplicito e con il rapporto', () => {
    expect(leggiArgomenti([])).toEqual({ applica: false, rapporto: null })
    expect(leggiArgomenti(['--applica', '--rapporto=r.json']).applica).toBe(true)
    expect(() => leggiArgomenti(['--applica'])).toThrow(/rapporto/)
    expect(() => leggiArgomenti(['--verifica', '--applica', '--rapporto=r'])).toThrow(/escludono/)
    expect(() => leggiArgomenti(['--forza'])).toThrow(/non riconosciuto/)
  })
})
