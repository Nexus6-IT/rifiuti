import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, sep } from 'path'

const SRC = join(__dirname, '..', '..')

/**
 * Guardia statica sui lettori di `waste_movements` (Fase 2 pezzo 3, R3).
 *
 * Con le rettifiche e gli annullamenti il registro contiene anche righe che non sono piu' il
 * dato vigente: chi calcola giacenze, MUD o anomalie deve contare solo le vigenti
 * (`domain/waste-movement/vigenza.ts`). Ogni file non spec che legge `waste_movements` (Prisma
 * `wasteMovement.` o SQL grezzo) deve stare in questo elenco con la scelta fatta:
 *  - 'vigenti': conta solo le vigenti, quindi deve importare `vigenza`;
 *  - 'ordinarie': guarda solo le registrazioni `ORDINARIA` (la ricopia del FIR), quindi deve
 *    filtrare `tipoAnnotazione: 'ORDINARIA'`;
 *  - 'tutte': legge ogni riga di proposito (numerazione, "esiste almeno un movimento", elenco).
 * Un file nuovo che legge i movimenti fa fallire il test finche' qualcuno non sceglie.
 *
 * Limiti noti: il controllo "vigenti" verifica solo che il file importi `vigenza`, non che ogni
 * singola query di un file gia in elenco lo usi; `senzaCommenti` non gestisce gli apici dentro
 * una regex literal (potrebbe scambiarli per l'inizio di una stringa).
 */
type Scelta = 'vigenti' | 'ordinarie' | 'tutte'

const LETTORI: Record<string, { scelta: Scelta; motivo: string }> = {
  'application/rentri/continuita/riallineamento/porte-riallineamento.ts': {
    scelta: 'tutte',
    motivo:
      "esecuzione della voce TRASMISSIONE_REGISTRO: conta le annotazioni del registro ancora da trasmettere entro l'ultima chiusura (stesso predicato del termine E0, rettifiche comprese); nessuna giacenza",
  },
  'application/rentri/continuita/riallineamento/riallineamenti.repository.ts': {
    scelta: 'tutte',
    motivo:
      "voci TRASMISSIONE_REGISTRO del riallineamento: annotazioni ancora da trasmettere a RENTRI (stesso predicato del termine E0, rettifiche comprese perche' vanno trasmesse anch'esse) raggruppate per registro; nessun conteggio ne' giacenza",
  },
  'application/conservazione/sorgenti/sorgente-registro.ts': {
    scelta: 'tutte',
    motivo:
      "date della prima e dell'ultima registrazione coperte da UN'esportazione RENTRI gia' validata (intervallo di progressivi fissato dall'esportazione): selezione del periodo e scadenza del versamento; nessun conteggio ne' giacenza",
  },
  'application/abbinamenti/abbinamenti-correzioni.ts': {
    scelta: 'tutte',
    motivo:
      'legge la testa corrente di UNA catena (ultima annotazione numerata) per confrontare i dati prima/dopo una correzione; il numero dei carichi e quello della radice; le righe vigenti le legge lettore-abbinamenti',
  },
  'application/abbinamenti/abbinamenti-scrittura.ts': {
    scelta: 'tutte',
    motivo:
      "legge solo il CER dell'annotazione appena scritta e i CER del registro per prendere i lock; l'ambito lo legge lettore-abbinamenti (vigenti)",
  },
  'application/abbinamenti/lettore-abbinamenti.ts': {
    scelta: 'vigenti',
    motivo:
      "ambito dell'abbinamento: teste vigenti con la loro radice; le righe di catene non vigenti risultano INCOERENTI",
  },
  'application/comunicazioni/dati-tracciato.service.ts': {
    scelta: 'tutte',
    motivo:
      'legge UNA riga per id (il movimento e la radice della sua catena) per agganciare i dati del tracciato alla radice; nessun conteggio',
  },
  'application/comunicazioni/lettore-movimenti-orso.ts': {
    scelta: 'vigenti',
    motivo:
      'movimenti e giacenze a fine mese della comunicazione O.R.SO.: contano solo le righe vigenti (rettifiche e annullamenti)',
  },
  'application/comunicazioni/marcatura-consorzi.service.ts': {
    scelta: 'tutte',
    motivo:
      "legge righe per id (il movimento e la radice della sua catena) per salvare la correzione per consorzio o mostrare la marcatura; nessun conteggio: l'estratto legge i vigenti con lettore-movimenti-orso",
  },
  'application/anomaly/anomaly-detection.service.ts': {
    scelta: 'vigenti',
    motivo: 'giacenze impossibili: le catene annullate non contano',
  },
  'application/legami-movimento/letture-legame.ts': {
    scelta: 'tutte',
    motivo:
      'legge UNA riga per id: il movimento vigente di un legame (conferma, modifica, riammissione) e la TESTA di UNA catena per radice, anche un ANNULLAMENTO, per generare o riallineare il legame (azioni dalla lista); nessun conteggio',
  },
  'application/legami-movimento/aggiorna-prezzi.service.ts': {
    scelta: 'tutte',
    motivo:
      'legge solo il CER del movimento vigente di ogni legame (join per id) per controllare che la riga di listino sia ancora quella del CER; non conta nulla',
  },
  'application/legami-movimento/lista-legami.service.ts': {
    scelta: 'tutte',
    motivo:
      "lista «da collegare»: una riga per TESTA di catena, anche un ANNULLAMENTO, perche' un legame rimasto indietro rispetto alla testa (annullo, causale non piu' fatturabile) deve comparire come DA_RIALLINEARE",
  },
  'application/legami-movimento/impostazioni-fatturazione.service.ts': {
    scelta: 'vigenti',
    motivo:
      'conta i movimenti vigenti con causale fatturabile toccati da un cambio di «fatturazione da»: le catene annullate non contano',
  },
  'application/giacenze/eventi-deposito.ts': {
    scelta: 'vigenti',
    motivo:
      "eventi del FIFO del deposito: solo le vigenti; la pericolosita guarda l'asterisco su tutte le righe dell'azienda",
  },
  'application/giacenze/giacenze.service.ts': {
    scelta: 'vigenti',
    motivo: 'giacenze, carico piu vecchio e scarichi dei FIR annullati',
  },
  'application/mud/aggregazione/mud-aggregazione-a2bf11e.oracolo-spec.ts': {
    scelta: 'vigenti',
    motivo: 'oracolo dei test di equivalenza F2-8, mai usato in produzione',
  },
  'application/mud/aggregazione/mud-seed.postgres-spec.ts': {
    scelta: 'tutte',
    motivo: 'seed degli spec Postgres del MUD: scrive movimenti di prova, non calcola nulla',
  },
  'application/mud/aggregazione/mud-aggregazione.service.ts': {
    scelta: 'vigenti',
    motivo: "movimenti dell'anno, anni precedenti, scarichi dei FIR, saldi al 31 dicembre",
  },
  'application/pese/movimenti-collegati.ts': {
    scelta: 'vigenti',
    motivo: 'collegamento accesso-annotazione: radice ORDINARIA e testa vigente della catena',
  },
  'application/rentri/registro/trasmissioni-registro.repository.ts': {
    scelta: 'tutte',
    motivo:
      'adozione delle righe di trasmissione: ogni annotazione e una registrazione RENTRI, anche una correzione',
  },
  'application/rentri/registro/catena-importata.ts': {
    scelta: 'tutte',
    motivo:
      'frammento SQL della Fase 3: risale la catena delle correzioni (movimento_rettificato_id) per non adottare una correzione di un importato non riconciliato; non calcola nulla',
  },
  'application/rentri/registro/accoda-trasmissione-rentri.use-case.ts': {
    scelta: 'tutte',
    motivo:
      'accodamento manuale e dichiarazione: ogni annotazione, anche una correzione, e una registrazione RENTRI',
  },
  'application/rentri/registro/limite-esportazione-mensile.ts': {
    scelta: 'tutte',
    motivo:
      "data di annotazione piu vecchia ancora non confermata da RENTRI per registro (limite dell'esportazione mensile): ogni annotazione e una registrazione RENTRI, anche una correzione; nessun conteggio di giacenze",
  },
  'application/rentri/registro/scadenza-trasmissione-rentri.ts': {
    scelta: 'tutte',
    motivo:
      'data di annotazione piu vecchia ancora da trasmettere per registro (termine mensile): ogni annotazione e una registrazione RENTRI, anche una correzione; nessun conteggio di giacenze',
  },
  'application/rentri/registro/impostazioni-rentri-registro.service.ts': {
    scelta: 'tutte',
    motivo:
      'conteggi di allineamento con RENTRI: ogni annotazione e una registrazione, vigente o no',
  },
  'application/rentri/registro/lettore-annotazioni-rentri.ts': {
    scelta: 'tutte',
    motivo: 'ogni annotazione e una registrazione RENTRI; i riferimenti di carico usano le vigenti',
  },
  'application/rentri/registro/genera-esportazione-registro-rentri.use-case.ts': {
    scelta: 'tutte',
    motivo:
      "l'esportazione XML contiene OGNI annotazione del registro (anche non vigenti): legge solo numeri, anno e autore per delimitare l'intervallo contiguo; i dati li legge lettore-annotazioni-rentri",
  },
  'application/registro/causali/causali-registro.service.ts': {
    scelta: 'tutte',
    motivo:
      "usata e ultimo giorno d'uso di una versione: ogni annotazione conta, anche rettificata o annullamento",
  },
  'application/registro/giacenza-disponibile.ts': {
    scelta: 'vigenti',
    motivo: 'saldi del registro e unita non di massa',
  },
  'application/registro/giacenze-iniziali.service.ts': {
    scelta: 'vigenti',
    motivo:
      "avviso G8 solo sulle vigenti; elenco e controllaNonUsata leggono invece tutte le righe (una correzione SCARICO dopo l'apertura la rende usata)",
  },
  'application/registro/use-cases/registra-movimento.use-case.ts': {
    scelta: 'ordinarie',
    motivo:
      'ricopia del FIR e messaggio del doppio solo sulle ORDINARIE; la numerazione (MAX) legge tutte le righe',
  },
  'application/registro/numerazione-annotazione.ts': {
    scelta: 'tutte',
    motivo: 'numerazione (MAX) e hash precedente: ogni riga del registro, vigente o no',
  },
  'application/registro/use-cases/correggi-movimento.use-case.ts': {
    scelta: 'tutte',
    motivo: "legge l'annotazione da correggere, le sue correzioni e la radice della catena",
  },
  'application/registro/progressivo-iniziale.service.ts': {
    scelta: 'tutte',
    motivo: 'haMovimenti: qualunque riga, correzioni comprese, blocca il progressivo iniziale',
  },
  'application/registro/queries/list-movimenti.handler.ts': {
    scelta: 'tutte',
    motivo: 'elenco del registro: mostra ogni riga con il suo stato',
  },
  'application/registro/verifica-catena-registro.service.ts': {
    scelta: 'tutte',
    motivo: 'la catena degli hash comprende ogni riga, vigente o no',
  },
  'application/fatturazione/selezione-fatturazione.ts': {
    scelta: 'tutte',
    motivo:
      'legge quantita, unita, CER e FIR del movimento vigente di ogni legame CONFERMATO (per id); la scelta delle teste e dei legami indietro e del frammento sqlCandidati della lista',
  },
  'application/fatturazione/scostamenti.service.ts': {
    scelta: 'tutte',
    motivo:
      'legge per chiave primaria i movimenti della pagina (testa vigente e movimento fatturato) per confrontare quantita, CER e causale; nessun conteggio ne` ambito',
  },
  'test-support/migrazione/annullamento-di-test.ts': {
    scelta: 'tutte',
    motivo:
      'fixture degli spec Postgres di I10: conta i movimenti del lotto da annullare e le righe che la funzione cancella; non calcola nulla',
  },
  'test-support/migrazione/movimento-importato.ts': {
    scelta: 'tutte',
    motivo:
      'fixture degli spec Postgres della Fase 3: crea un movimento importato con la sua riga di blocco; non calcola nulla',
  },
  'test-support/esportazioni-registro-di-prova.ts': {
    scelta: 'tutte',
    motivo:
      'fixture di test: scrive annotazioni numerate per provare le esportazioni XML del registro',
  },
  'test-support/fatturazione-annullo-di-test.ts': {
    scelta: 'tutte',
    motivo:
      'fixture degli spec Postgres di annullo e storno: legge la radice e crea una rettifica di prova; non calcola nulla',
  },
  'test-support/fatturazione-di-test.ts': {
    scelta: 'tutte',
    motivo:
      'fixture degli spec Postgres della fatturazione: inserisce movimenti di prova (scenario di volume), non calcola nulla',
  },
  'test-support/legami-di-test.ts': {
    scelta: 'tutte',
    motivo:
      'fixture degli spec Postgres dei legami (4.3): scrive un movimento di prova e ne cerca il primo progressivo libero, non calcola nulla',
  },
  'infrastructure/rentri/rentri-unita-locale.service.ts': {
    scelta: 'tutte',
    motivo: 'una sede con qualunque riga nel registro non si elimina',
  },
  'application/migrazione/riconciliazione/leggi-destinazione.ts': {
    scelta: 'tutte',
    motivo:
      "riconciliazione dell'import (I8): conta le righe che portano l'id del lotto (tutte ORDINARIE per costruzione: le correzioni F2-3 non hanno il lotto), con totali, numerazione e stato RENTRI, solo per il confronto col rapporto sorgente; non calcola giacenze ne' MUD",
  },
  'application/migrazione/riconciliazione/riconciliazione.service.ts': {
    scelta: 'tutte',
    motivo:
      "riconciliazione dell'import (I8): sceglie le righe del campione a mano fra quelle del lotto (ordinate per l'impronta del seme), senza contarle come dato vigente",
  },
}

function sorgenti(dir: string): string[] {
  return readdirSync(dir).flatMap(nome => {
    const percorso = join(dir, nome)
    if (statSync(percorso).isDirectory()) return sorgenti(percorso)
    return nome.endsWith('.ts') && !nome.endsWith('.spec.ts') ? [percorso] : []
  })
}

/** Toglie i commenti rispettando le stringhe e i template. */
function senzaCommenti(testo: string): string {
  let fuori = ''
  let i = 0
  while (i < testo.length) {
    const c = testo[i]
    const n = testo[i + 1]
    if (c === '/' && n === '/') {
      while (i < testo.length && testo[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      const fine = testo.indexOf('*/', i + 2)
      i = fine === -1 ? testo.length : fine + 2
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < testo.length && testo[j] !== c) j += testo[j] === '\\' ? 2 : 1
      fuori += testo.slice(i, j + 1)
      i = j + 1
    } else {
      fuori += c
      i++
    }
  }
  return fuori
}

/** Lettura dei movimenti: client Prisma, relazioni inverse o SQL grezzo. */
const LEGGE_MOVIMENTI =
  /\bwasteMovement\.|\bwaste_movements\b|\b(wasteMovements|recordedMovements)\b|\bmovimenti\s*:\s*(true|\{)/

function leggeMovimenti(testo: string): boolean {
  return LEGGE_MOVIMENTI.test(senzaCommenti(testo))
}

/** Problemi di un sorgente rispetto alla scelta dichiarata; vuoto se e' in regola. */
function problemi(testo: string, scelta: Scelta): string[] {
  const codice = senzaCommenti(testo)
  const out: string[] = []
  if (scelta === 'vigenti' && !/domain\/waste-movement\/vigenza/.test(codice)) {
    out.push('dichiara "vigenti" ma non importa vigenza')
  }
  if (scelta === 'ordinarie' && !/tipoAnnotazione:\s*'ORDINARIA'/.test(codice)) {
    out.push('dichiara "ordinarie" ma non filtra tipoAnnotazione ORDINARIA')
  }
  return out
}

function lettori(): string[] {
  return sorgenti(SRC)
    .map(f => relative(SRC, f).split(sep).join('/'))
    .filter(rel => leggeMovimenti(readFileSync(join(SRC, rel), 'utf8')))
    .sort()
}

describe('lettori dei movimenti', () => {
  it("i file che leggono waste_movements sono esattamente quelli dell'elenco", () => {
    const trovati = lettori().filter(f => f !== 'domain/waste-movement/vigenza.ts')
    const elencati = Object.keys(LETTORI).sort()
    const nuovi = trovati.filter(f => !elencati.includes(f))
    const obsoleti = elencati.filter(f => !trovati.includes(f))
    expect({ nuovi, obsoleti }).toEqual({ nuovi: [], obsoleti: [] })
  })

  it('ogni voce ha un motivo', () => {
    for (const [file, { motivo }] of Object.entries(LETTORI)) {
      expect({ file, ok: motivo.trim().length > 10 }).toEqual({ file, ok: true })
    }
  })

  it('ogni lettore rispetta la scelta dichiarata', () => {
    const risultato: Record<string, string[]> = {}
    for (const [file, { scelta }] of Object.entries(LETTORI)) {
      const p = problemi(readFileSync(join(SRC, file), 'utf8'), scelta)
      if (p.length > 0) risultato[file] = p
    }
    expect(risultato).toEqual({})
  })

  describe('la guardia funziona (sorgenti finti)', () => {
    it('riconosce Prisma, SQL grezzo e le relazioni inverse', () => {
      expect(leggeMovimenti('await this.prisma.wasteMovement.findMany({})')).toBe(true)
      expect(leggeMovimenti('tx.$queryRaw`SELECT 1 FROM waste_movements`')).toBe(true)
      expect(leggeMovimenti('tenant.wasteMovements')).toBe(true)
      expect(
        leggeMovimenti('prisma.registroRifiuti.findMany({ include: { movimenti: true } })')
      ).toBe(true)
      expect(
        leggeMovimenti('registro.findMany({ select: { movimenti: { select: { id: true } } } })')
      ).toBe(true)
      // un campo "movimenti" di un oggetto qualunque (array, non relazione) non e' una lettura
      expect(leggeMovimenti('const out = { movimenti: [1, 2] }')).toBe(false)
    })

    it('ignora i commenti', () => {
      expect(leggeMovimenti('// legge wasteMovement.findMany\n/* waste_movements */')).toBe(false)
    })

    it('un lettore "vigenti" senza vigenza fallisce, con vigenza passa', () => {
      const senza = 'const x = await prisma.wasteMovement.findMany({ where: { tenantId } })'
      const con = `import { WHERE_VIGENTE } from '../../domain/waste-movement/vigenza'\n${senza}`
      expect(problemi(senza, 'vigenti')).toHaveLength(1)
      expect(problemi(con, 'vigenti')).toEqual([])
    })

    it('un lettore "ordinarie" senza filtro fallisce, con filtro passa', () => {
      const senza = 'prisma.wasteMovement.findMany({ where: { firId } })'
      const con =
        "prisma.wasteMovement.findMany({ where: { firId, tipoAnnotazione: 'ORDINARIA' } })"
      expect(problemi(senza, 'ordinarie')).toHaveLength(1)
      expect(problemi(con, 'ordinarie')).toEqual([])
    })

    it('un lettore "tutte" non ha requisiti', () => {
      expect(problemi('prisma.wasteMovement.count()', 'tutte')).toEqual([])
    })
  })
})
