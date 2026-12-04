import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { eseguiCli } from '../../../cli/migrazione-prepara'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  RIGHE_ADDEBITI_PROVA,
  scriviStagingAddebitiProva,
  sezioneAddebitiDiProva,
} from '../../../test-support/migrazione/staging-addebiti-di-prova'
import { apriStaging } from '../staging/lettore-staging'
import { PacchettoError } from './errori-pacchetto'
import { validaMappa } from './mappa-import'
import { preparaAddebiti, RisultatoAddebitiPacchetto } from './prepara-addebiti'
import { validaRecordAddebito } from './record-addebiti'

/** I12a T1: ADDEBITI + CONDIZIONI DI PAGAMENTO -> fase `addebiti` (fixture SINTETICHE, nessun `.bak`). */
describe('I12a: preparaAddebiti (trasformazione pura)', () => {
  let radice: string
  let cartella: string
  let r: RisultatoAddebitiPacchetto
  const seme = 7_100_000 + (Date.now() % 100_000)
  const mappa = (sezione: Record<string, unknown> | null = sezioneAddebitiDiProva()) =>
    validaMappa({ ...mappaValida(), ...(sezione === null ? {} : { addebiti: sezione }) })
  const scarto = (codice: string) => r.scarti.find(s => s.codice === codice)?.conteggio ?? 0
  const avviso = (codice: string) => r.avvisi.find(s => s.codice === codice)?.conteggio ?? 0
  const per = (codice: string) => r.addebiti.find(a => a.codice === codice)

  beforeAll(async () => {
    radice = await mkdtemp(join(tmpdir(), 'prep-add-'))
    cartella = (await scriviStagingAddebitiProva(radice, seme)).cartella
    r = await preparaAddebiti(await apriStaging(cartella), mappa())
  })
  afterAll(() => rm(radice, { recursive: true, force: true }))

  it('produce solo gli addebiti validi, in ordine di riga', () => {
    expect(r.addebiti.map(a => a.codice)).toEqual(['00001', '00002', '00003'])
    expect(r.addebiti.map(a => a.legacyKey)).toEqual([
      '0001|ADD|00001',
      '0001|ADD|00002',
      '0001|ADD|00003',
    ])
  })

  it('i record superano la validazione del server', () => {
    for (const a of r.addebiti) expect(() => validaRecordAddebito(a, mappa())).not.toThrow()
  })

  it('addebito 1: codifiche tradotte dalla mappa, sei listini in decimale esatto', () => {
    const a = per('00001')!
    expect(a).toMatchObject({
      descrizione: 'Ritiro rifiuti speciali',
      unitaMisura: 'KG',
      tipo: 'V',
      tipoProvvigione: 'SCONTATO',
      codiceIva: '22',
      gruppo: '001',
      categoria: '010',
      centroRicavo: '001',
      categoriaStatistica1: '011',
      categoriaStatistica2: null,
      appunti: 'primo appunto\nsecondo appunto',
      notaUsoInterno: 'nota interna',
    })
    expect(a.listini).toEqual([
      { numero: 1, prezzo: '0.15', sconto: '10+5', provvigione: '2' },
      { numero: 2, prezzo: '1234.5', sconto: '10.5', provvigione: '1+1' },
      { numero: 3, prezzo: '12', sconto: null, provvigione: null },
      { numero: 4, prezzo: '0.000001', sconto: null, provvigione: null },
      { numero: 5, prezzo: '12345678.123456', sconto: null, provvigione: null },
      { numero: 6, prezzo: null, sconto: null, provvigione: null },
    ])
  })

  it('addebito 2: tipo F, provvigione sul lordo; contropartita e articolo non importati (avvisi)', () => {
    const a = per('00002')!
    expect(a).toMatchObject({ tipo: 'F', tipoProvvigione: 'LORDO', gruppo: '002', codiceIva: '10' })
    expect(avviso('CONTROPARTITA_NON_IMPORTATA')).toBe(1)
    expect(avviso('ARTICOLO_MAGAZZINO_NON_IMPORTATO')).toBe(1)
  })

  it('addebito 3: IVA assente = nessun codice (avviso), prezzo a sette decimali arrotondato (avviso)', () => {
    const a = per('00003')!
    expect(a.codiceIva).toBeNull()
    expect(a.listini[0].prezzo).toBe('0.123457')
    expect(avviso('IVA_ASSENTE')).toBe(1)
    expect(avviso('PREZZO_ARROTONDATO')).toBe(1)
  })

  it('un prezzo zero diventa nessun prezzo, con avviso PREZZO_ZERO', () => {
    expect(avviso('PREZZO_ZERO')).toBe(1)
    expect(per('00001')!.listini[5].prezzo).toBeNull()
  })

  it('un tipo in minuscolo e portato in maiuscolo', async () => {
    const s = await scriviStagingAddebitiProva(await mkdtemp(join(radice, 'ts-')), seme + 21, {
      righe: [{ COD: '1', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '22', TIPADD: 'ts' }],
    })
    const x = await preparaAddebiti(await apriStaging(s.cartella), mappa())
    expect(x.addebiti[0].tipo).toBe('TS')
  })

  it('ogni scarto ha il suo codice tipato e nessuna riga e corretta in silenzio', () => {
    expect(scarto('CODICE_NON_VALIDO')).toBe(1)
    expect(scarto('DESCRIZIONE_ASSENTE')).toBe(1)
    expect(scarto('GRUPPO_ASSENTE')).toBe(1)
    expect(scarto('PREZZO_NON_VALIDO')).toBe(1)
    expect(scarto('CASCATA_NON_VALIDA')).toBe(1)
    expect(scarto('TIPO_NON_AMMESSO')).toBe(1)
    expect(scarto('TIPO_PROVVIGIONE_NON_VALIDO')).toBe(1)
    expect(scarto('UNITA_MISURA_NON_VALIDA')).toBe(2)
    expect(scarto('CODICE_DUPLICATO')).toBe(1)
    expect(scarto('DESCRIZIONE_TROPPO_LUNGA')).toBe(1)
    const scartate = r.scarti.reduce((n, s) => n + s.conteggio, 0)
    expect(scartate + r.addebiti.length).toBe(RIGHE_ADDEBITI_PROVA.length)
  })

  it('il rapporto non contiene valori: solo tabella, codice e conteggio', () => {
    const testo = JSON.stringify([r.scarti, r.avvisi])
    for (const v of ['Ritiro', 'appunto', 'SERVIZI', 'nota interna', '4010', 'ART1']) {
      expect(testo).not.toContain(v)
    }
  })

  it('senza sezione addebiti nella mappa l ambito non si prepara (avviso), senza toccare il resto', async () => {
    const x = await preparaAddebiti(await apriStaging(cartella), mappa(null))
    expect(x.addebiti).toEqual([])
    expect(x.avvisi).toEqual([
      { tabella: 'ADDEBITI', codice: 'SEZIONE_MAPPA_ASSENTE', conteggio: 1 },
    ])
  })

  it('senza la tabella ADDEBITI nello staging non c e nulla da preparare', async () => {
    const s = await (
      await import('../../../test-support/migrazione/staging-anagrafiche-di-prova')
    ).scriviStagingAnagraficheProva(await mkdtemp(join(radice, 'solo-')), seme + 50, {
      senzaMovimenti: true,
    })
    const x = await preparaAddebiti(await apriStaging(s.cartella), mappa())
    expect(x.addebiti).toEqual([])
    expect(x.avvisi).toEqual([])
  })

  describe('codici non mappati: il pacchetto non si produce, mai un codice nuovo', () => {
    const provaNonMappato = async (
      opzioni: Parameters<typeof scriviStagingAddebitiProva>[2],
      atteso: RegExp
    ) => {
      const s = await scriviStagingAddebitiProva(
        await mkdtemp(join(radice, 'nm-')),
        seme + 7,
        opzioni
      )
      const p = preparaAddebiti(await apriStaging(s.cartella), mappa())
      await expect(p).rejects.toBeInstanceOf(PacchettoError)
      await expect(p).rejects.toMatchObject({ codice: 'CODICE_NON_MAPPATO' })
      await expect(p).rejects.toThrow(atteso)
    }

    it('un codice IVA senza corrispondenza', async () => {
      await provaNonMappato(
        { righe: [{ COD: '1', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '99' }] },
        /IVA[^;]*99/
      )
    })

    it('anche se la riga verrebbe scartata per altro (il codice resta da mappare)', async () => {
      await provaNonMappato(
        { righe: [{ COD: 'AB', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '97' }] },
        /IVA[^;]*97/
      )
    })

    it('un gruppo, una categoria o un centro senza corrispondenza', async () => {
      await provaNonMappato(
        { righe: [{ COD: '1', DES: 'x', GRUPPO: 'IGNOTO', UM: 'KG', IVA: '22' }] },
        /GRUPPO[^;]*IGNOTO/
      )
      await provaNonMappato(
        { righe: [{ COD: '1', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '22', CATADD: '77' }] },
        /CATEGORIA[^;]*77/
      )
      await provaNonMappato(
        { righe: [{ COD: '1', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '22', CENTROCR: '88' }] },
        /CENTRO_RICAVO[^;]*88/
      )
    })

    it('una condizione di pagamento senza corrispondenza', async () => {
      await provaNonMappato(
        {
          condizioni: [
            ['BB30', 'x', 'BB'],
            ['XX99', 'y', 'XX'],
          ],
        },
        /CONDIZIONI_PAGAMENTO[^;]*XX99/
      )
    })

    it('elenca tutti i generi mancanti in un solo errore', async () => {
      const s = await scriviStagingAddebitiProva(await mkdtemp(join(radice, 'nm-')), seme + 8, {
        righe: [{ COD: '1', DES: 'x', GRUPPO: 'IGNOTO', UM: 'KG', IVA: '99' }],
      })
      try {
        await preparaAddebiti(await apriStaging(s.cartella), mappa())
        throw new Error('doveva fallire')
      } catch (e) {
        expect((e as PacchettoError).dettaglio).toMatch(/IVA/)
        expect((e as PacchettoError).dettaglio).toMatch(/GRUPPO/)
      }
    })

    it('il confronto dei codici ignora maiuscole e spazi ai bordi', async () => {
      const s = await scriviStagingAddebitiProva(await mkdtemp(join(radice, 'nm-')), seme + 9, {
        righe: [{ COD: '1', DES: 'x', GRUPPO: ' servizi ', UM: 'KG', IVA: ' 22 ' }],
      })
      const x = await preparaAddebiti(await apriStaging(s.cartella), mappa())
      expect(x.addebiti).toHaveLength(1)
      expect(x.addebiti[0].gruppo).toBe('001')
    })
  })

  describe('migrazione:prepara scrive il pacchetto', () => {
    it('ambito ADDEBITI, fase addebiti, e la riga del pacchetto e valida per il server', async () => {
      const out: string[] = []
      const err: string[] = []
      const mappaFile = join(radice, 'mappa.json')
      await (
        await import('fs/promises')
      ).writeFile(
        mappaFile,
        JSON.stringify({ ...mappaValida(), addebiti: sezioneAddebitiDiProva() })
      )
      const dest = join(radice, 'pk')
      const codice = await eseguiCli([cartella, '--mappa', mappaFile, '--destinazione', dest], {
        scrivi: m => out.push(m),
        errore: m => err.push(m),
      })
      expect(err).toEqual([])
      expect(codice).toBe(0)
      expect(out.join('\n')).toMatch(/ADDEBITI\/addebiti: 3 righe/)
      const righe = (await readFile(join(dest, 'WW00012026', 'addebiti-addebiti.jsonl'), 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
      expect(righe).toHaveLength(3)
      for (const x of righe) expect(() => validaRecordAddebito(x, mappa())).not.toThrow()
    })

    it('un codice non mappato fa uscire con 2 e non scrive nulla', async () => {
      const s = await scriviStagingAddebitiProva(await mkdtemp(join(radice, 'cli-')), seme + 11, {
        righe: [{ COD: '1', DES: 'x', GRUPPO: 'SERVIZI', UM: 'KG', IVA: '99' }],
      })
      const mappaFile = join(radice, 'mappa2.json')
      await (
        await import('fs/promises')
      ).writeFile(
        mappaFile,
        JSON.stringify({ ...mappaValida(), addebiti: sezioneAddebitiDiProva() })
      )
      const err: string[] = []
      const dest = join(radice, 'pk2')
      const codice = await eseguiCli([s.cartella, '--mappa', mappaFile, '--destinazione', dest], {
        scrivi: () => undefined,
        errore: m => err.push(m),
      })
      expect(codice).toBe(2)
      expect(err.join('\n')).toMatch(/CODICE_NON_MAPPATO/)
      await expect(readFile(join(dest, 'WW00012026', 'manifest.json'))).rejects.toThrow()
    })
  })
})
