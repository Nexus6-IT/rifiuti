import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  RIGHE_ADDEBCON_PROVA,
  RIGHE_CONTRATTI_PROVA,
  scriviStagingContrattiProva,
  sezioneAddebitiDiProva,
  sezioneContrattiDiProva,
} from '../../../test-support/migrazione/staging-contratti-di-prova'
import { apriStaging } from '../staging/lettore-staging'
import { PacchettoError } from './errori-pacchetto'
import { validaMappa } from './mappa-import'
import { preparaContratti, RisultatoContrattiPacchetto } from './prepara-contratti'
import {
  validaRecordClienteContratto,
  validaRecordContrattoImport,
  validaRecordElencoImport,
  validaRecordRigaImport,
} from './record-contratti'

/** I12b T1-T3: CONTRATTI, ELENCHIADDEB, ADDEBCON -> fasi dell'ambito CONTRATTI (fixture SINTETICHE, nessun `.bak`). */
describe('I12b: preparaContratti (trasformazione pura)', () => {
  let radice: string
  let cartella: string
  let r: RisultatoContrattiPacchetto
  const seme = 7_300_000 + (Date.now() % 100_000)
  const mappa = (sezione: Record<string, unknown> | null = sezioneContrattiDiProva()) =>
    validaMappa({
      ...mappaValida(),
      addebiti: sezioneAddebitiDiProva(),
      ...(sezione === null ? {} : { contratti: sezione }),
    })
  const scarto = (tabella: string, codice: string) =>
    r.scarti.find(s => s.tabella === tabella && s.codice === codice)?.conteggio ?? 0
  const avviso = (codice: string) => r.avvisi.find(s => s.codice === codice)?.conteggio ?? 0
  const contratto = (cod: string) =>
    r.contratti.find(c => c.legacyKey === `0001|CTR|000001|${cod}`)!
  const riga = (cod: number) => r.righe.find(x => x.legacyKey === `0001|RIG|${cod}`)!

  beforeAll(async () => {
    radice = await mkdtemp(join(tmpdir(), 'prep-con-'))
    cartella = (await scriviStagingContrattiProva(radice, seme)).cartella
    r = await preparaContratti(await apriStaging(cartella), mappa())
  })
  afterAll(() => rm(radice, { recursive: true, force: true }))

  it('importa solo i contratti validi e crea un cliente per ditta citata', () => {
    expect(r.contratti.map(c => c.legacyKey)).toEqual([
      '0001|CTR|000001|001',
      '0001|CTR|000001|002',
      '0001|CTR|000001|003',
      '0001|CTR|000001|007',
    ])
    expect(r.clienti).toEqual([
      { legacyKey: '0001|C|000001', codice: '000001', sedeKey: '0001|C|000001|SL' },
    ])
    expect(scarto('CONTRATTI', 'DATA_NON_VALIDA')).toBe(1)
    expect(scarto('CONTRATTI', 'PERIODI_NON_VALIDI')).toBe(1)
    expect(scarto('CONTRATTI', 'CONTRATTO_NON_VALIDO')).toBe(1)
    expect(scarto('CONTRATTI', 'DATA_INIZIO_ASSENTE')).toBe(1)
  })

  it('contratto 1: campi decodificati, rinnovo O -> S, mappa applicata', () => {
    expect(contratto('001')).toMatchObject({
      numero: '000001-001',
      descrizione: 'Servizio ritiro rifiuti',
      stato: 'ATTIVO',
      dataInizio: '2024-01-01',
      dataFine: '2027-12-31',
      dataStipula: '2024-01-10',
      categoria: '001',
      tipo: '001',
      condizionePagamento: 'BB30',
      registroIva: '01',
      rinnovoAutomatico: true,
      codiceRinnovo: 'S',
      incrementoIstat: true,
      commessa: 'COMM1',
      validitaQuantita: 12,
      validitaUnita: 'M',
      ritenutaPercentuale: '4',
      annotazioni: ['prima annotazione', 'seconda annotazione'],
      motivoAnnullo: null,
    })
    expect(contratto('001').periodi).toHaveLength(4)
    expect(contratto('001').periodi[1]).toEqual({
      giornoInizio: 1,
      meseInizio: 4,
      giornoFine: 30,
      meseFine: 6,
    })
  })

  it('stato di partenza dal gestionale precedente (Q9): sospeso, sospeso solo movimenti, annullato', () => {
    expect(contratto('002').stato).toBe('SOSPESO')
    expect(contratto('007').stato).toBe('SOSPESO_MOVIMENTI')
    expect(contratto('003')).toMatchObject({
      stato: 'ANNULLATO',
      motivoAnnullo: 'Annullato nel gestionale precedente',
    })
  })

  it('un numero ripetuto o assente prende il numero di sostituzione (avviso solo se c era un numero)', () => {
    expect(contratto('002').numero).toBe('000001-002')
    expect(contratto('007').numero).toBe('000001-007')
    expect(avviso('NUMERO_CONTRATTO_SOSTITUITO')).toBe(2) // CT-001 sul contratto 1 e sul 7
  })

  it('campi non importati contati, mai riportati', () => {
    expect(avviso('CAMPO_CONTRATTO_NON_IMPORTATO')).toBe(2) // BAN e TFAT del contratto 1
    expect(JSON.stringify(r.avvisi)).not.toContain('0001')
  })

  it('elenchi: solo quelli di un contratto importato', () => {
    expect(r.elenchi.map(e => e.legacyKey)).toEqual([
      '0001|ELE|000001|001|001',
      '0001|ELE|000001|001|002',
      '0001|ELE|000001|002|001',
    ])
    expect(r.elenchi[0]).toMatchObject({ descrizione: 'Elenco servizi', nota1: 'nota uno' })
    expect(scarto('ELENCHIADDEB', 'CONTRATTO_ASSENTE')).toBe(1)
  })

  it('righe: scarti tipati; D seguita da A ha il suo codice', () => {
    expect(r.righe.map(x => x.legacyKey)).toEqual(
      [1, 2, 3, 4, 7, 8, 11, 12].map(n => `0001|RIG|${n}`)
    )
    expect(scarto('ADDEBCON', 'SCAGLIONI_DW_SEGUITI_DA_AX')).toBe(1)
    expect(scarto('ADDEBCON', 'GIA_FATTURATO_NON_TRADUCIBILE')).toBe(1)
    expect(scarto('ADDEBCON', 'ELENCO_ASSENTE')).toBe(1)
    expect(scarto('ADDEBCON', 'TIPO_NON_AMMESSO')).toBe(1)
  })

  it('riga CER: cifre del CER, sconto, stato fisico e operazione', () => {
    expect(riga(1)).toMatchObject({
      tipo: 'CER',
      cerCifre: '200301',
      addebitoCodice: null,
      tipoQuantita: 'PESO_NETTO',
      prezzo: '0.12',
      sconto: '5',
      codiceIva: '22',
      statoFisico: 'S',
      operazione: 'R13',
    })
  })

  it('riga con prezzo speciale: fasce in decimale esatto, applica a periodo', () => {
    expect(riga(4)).toMatchObject({ prezzoSpeciale: true, prezzo: null, applicaA: 'PERIODO' })
    expect(riga(4).scaglioni).toEqual([
      {
        ordine: 1,
        finoA: '1000',
        prezzo: '0.1',
        sconto: null,
        provvigione: null,
        tipoCalcolo: 'A',
      },
      {
        ordine: 2,
        finoA: '5000',
        prezzo: '0.08',
        sconto: null,
        provvigione: null,
        tipoCalcolo: 'A',
      },
      { ordine: 7, finoA: null, prezzo: '0.05', sconto: null, provvigione: null, tipoCalcolo: 'A' },
    ])
  })

  it("riga senza IVA: prende quella dell'addebito al caricamento (avviso)", () => {
    expect(riga(7).codiceIva).toBeNull()
    expect(avviso('RIGA_IVA_DALL_ADDEBITO')).toBe(1)
  })

  describe('marcatori del pregresso (decisione del 05/12)', () => {
    it('canone senza scadenze: dal primo giorno del contratto al taglio', () => {
      expect(riga(2).marcatori).toEqual([
        { tipo: 'PERIODO_CANONE', chiaveCompetenza: '2024-01-01/2026-06-30' },
      ])
      // contratto 2 sospeso, inizio 2025-03-01
      expect(riga(8).marcatori).toEqual([
        { tipo: 'PERIODO_CANONE', chiaveCompetenza: '2025-03-01/2026-06-30' },
      ])
    })

    it('scadenze fatturate (GIAF valorizzato): una per data, anche in anticipo dopo il taglio', () => {
      expect(riga(3).scadenze.map(s => [s.ordine, s.giorno, s.mese, s.anno])).toEqual([
        [1, 15, 3, 2026],
        [2, 31, 12, 2026],
        [3, 31, 3, null],
        [4, 30, 9, null],
      ])
      expect(riga(3).marcatori).toEqual([
        { tipo: 'SCADENZA_FISSO', chiaveCompetenza: '2026-03-15' },
        { tipo: 'SCADENZA_FISSO', chiaveCompetenza: '2026-12-31' },
        { tipo: 'SCADENZA_FISSO', chiaveCompetenza: '2025-09-30' },
      ])
      // 31/03 ogni anno non fatturata nei 12 mesi: nessun marcatore, contata (sara' un arretrato)
      expect(avviso('SCADENZA_NON_FATTURATA_NELLA_FINESTRA')).toBe(1)
    })

    it('quantita fissa zero e righe non F: nessun marcatore', () => {
      expect(riga(12).marcatori).toEqual([])
      expect(riga(1).marcatori).toEqual([])
      expect(riga(11).marcatori).toEqual([])
    })

    it('conteggi di canoni e scadenze nel rapporto', () => {
      expect(avviso('MARCATORI_CANONE_PREGRESSO')).toBe(3) // righe 2, 7 e 8
      expect(avviso('MARCATORI_SCADENZE_PREGRESSO')).toBe(3)
    })
  })

  it('i record superano la validazione del server (stesse regole del motore 4.1/4.2)', () => {
    const m = mappa()
    for (const c of r.clienti) expect(() => validaRecordClienteContratto(c, m)).not.toThrow()
    for (const c of r.contratti) expect(() => validaRecordContrattoImport(c, m)).not.toThrow()
    for (const e of r.elenchi) expect(() => validaRecordElencoImport(e, m)).not.toThrow()
    for (const x of r.righe) expect(() => validaRecordRigaImport(x, m)).not.toThrow()
  })

  it('il server rifiuta un record con una chiave o un codice diverso da quelli della mappa', () => {
    const m = mappa()
    expect(() =>
      validaRecordContrattoImport({ ...contratto('001'), legacyKey: '0002|CTR|000001|001' }, m)
    ).toThrow(PacchettoError)
    expect(() =>
      validaRecordContrattoImport({ ...contratto('001'), registroIva: '99' }, m)
    ).toThrow(PacchettoError)
    expect(() =>
      validaRecordRigaImport(
        { ...riga(2), marcatori: [{ tipo: 'CONGUAGLIO', chiaveCompetenza: '2026-01-01' }] },
        m
      )
    ).toThrow(PacchettoError)
    // marcatori su una riga che non e' F
    expect(() =>
      validaRecordRigaImport(
        {
          ...riga(1),
          marcatori: [{ tipo: 'PERIODO_CANONE', chiaveCompetenza: '2024-01-01/2026-06-30' }],
        },
        m
      )
    ).toThrow(PacchettoError)
  })

  describe('codici non mappati: la preparazione si ferma', () => {
    it.each([
      ['condizione di pagamento', { condizioniPagamento: [] }, 'CONDIZIONE_PAGAMENTO'],
      ['registro IVA', { registriIva: [] }, 'REGISTRO_IVA'],
      ['categoria del contratto', { categorieContratto: [] }, 'CATEGORIA_CONTRATTO'],
      ['tipo del contratto', { tipiContratto: [] }, 'TIPO_CONTRATTO'],
      ['codice IVA delle righe', { codiciIva: [{ legacy: '10', codice: '10' }] }, 'IVA'],
    ])('%s', async (_nome, variazione, genere) => {
      const st = await apriStaging(cartella)
      const e = await preparaContratti(
        st,
        mappa({ ...sezioneContrattiDiProva(), ...variazione })
      ).catch((x: unknown) => x)
      expect(e).toBeInstanceOf(PacchettoError)
      expect((e as PacchettoError).codice).toBe('CODICE_NON_MAPPATO')
      expect((e as PacchettoError).dettaglio).toContain(genere)
    })
  })

  it('senza la sezione della mappa non prepara nulla e lo dice', async () => {
    const x = await preparaContratti(await apriStaging(cartella), mappa(null))
    expect(x.contratti).toEqual([])
    expect(x.avvisi).toEqual([
      { tabella: 'CONTRATTI', codice: 'SEZIONE_MAPPA_ASSENTE', conteggio: 1 },
    ])
  })

  it('rapporto senza valori: nessuna descrizione o nota di prova', () => {
    const testo = JSON.stringify([r.scarti, r.avvisi])
    expect(testo).not.toContain('Servizio ritiro')
    expect(testo).not.toContain('nota uno')
  })

  it('le righe di prova sono sintetiche e coerenti con le attese', () => {
    expect(RIGHE_CONTRATTI_PROVA).toHaveLength(8)
    expect(RIGHE_ADDEBCON_PROVA).toHaveLength(12)
  })
})
