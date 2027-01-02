/**
 * Tabella delle rotte RENTRI bloccate in continuita' (K6, piano §4.2). Per ogni controller dell'elenco ogni
 * rotta (metodo con metadati `@Get/@Post/...`) deve comparire in UNA delle due liste: una rotta nuova senza
 * decisione fa fallire il test, cosi' nessuna operazione che chiama l'ente resta fuori per dimenticanza.
 */
import { METHOD_METADATA } from '@nestjs/common/constants'
import { BLOCCATO_IN_CONTINUITA } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'
import { RentriFirLifecycleController } from './rentri-fir-lifecycle.controller'
import { RentriTrasbordoParzialeController } from './rentri-trasbordo-parziale.controller'
import { RentriNuovoDestinatarioController } from './rentri-nuovo-destinatario.controller'
import { RENTRISyncController } from './rentri-sync.controller'
import { RentriCopieController } from './rentri-copie.controller'
import { RentriCopieCartaceeController } from './rentri-copie-cartacee.controller'
import { RentriXfirController } from './rentri-xfir.controller'
import { RentriFormulariController } from './rentri-formulari.controller'
import { RentriModalitaLegameController } from './rentri-modalita-legame.controller'
import { RentriTrasmissioniController } from './rentri-trasmissioni.controller'

interface Riga {
  controller: { name: string; prototype: object }
  /** Operazioni che chiamano l'ente (o lo presuppongono): 409 in continuita'. */
  bloccate: string[]
  /** Locali o di sola lettura di dati gia' nostri: restano disponibili. */
  libere: string[]
}

const TABELLA: Riga[] = [
  {
    controller: RentriFirLifecycleController,
    bloccate: [
      'accettaORespingi',
      'annulla',
      'caricaAllegato',
      'eliminaAllegato',
      'riprendiFirma',
      'rollbackFirma',
      'reset',
      'inviaQuantita',
      'inviaTrasporto',
      'firmaPartenza',
      'aggiungiAnnotazione',
      'firmaAnnotazione',
      'dichiaraSostaTecnica',
      'firmaSostaTecnica',
      'verificaSostaTecnica',
      'dichiaraTrasbordoTotale',
      'firmaTrasbordoTotale',
      'verificaTrasbordoTotale',
    ],
    libere: [
      'ultimoTrasporto',
      'getAzioniDisponibili',
      'elencaAllegati',
      // `getAzioniDisponibili` e `scaricaPdf` leggono dall'ente ma non scrivono nulla: se l'ente e' giu'
      // rispondono con il loro errore, e il FIR gia' archiviato si stampa come oggi (§4.3).
      'scaricaPdf',
      'firmaInAttesa',
      'elencaEventi',
    ],
  },
  {
    controller: RentriTrasbordoParzialeController,
    bloccate: ['dichiaraTrasbordoParziale', 'riprendiTrasbordoParziale', 'firmaTrasbordoParziale'],
    libere: ['legami'],
  },
  {
    controller: RentriNuovoDestinatarioController,
    bloccate: ['indicaNuovoDestinatario', 'firmaNuovoDestinatario', 'verificaNuovoDestinatario'],
    libere: ['elencaDestinatariSuccessivi'],
  },
  {
    controller: RENTRISyncController,
    bloccate: ['syncFIR', 'batchSync'],
    libere: ['confermaLegame', 'getSyncStatus', 'getSyncLogs', 'getQueueMetrics'],
  },
  {
    controller: RentriCopieController,
    bloccate: ['aggiorna', 'restituisci', 'conferma'],
    libere: ['copieDelFir', 'daConfermare', 'senzaFirLocale'],
  },
  {
    controller: RentriCopieCartaceeController,
    // Le scansioni salvate (pila 14, P3a): salvare e' LOCALE e serve proprio in continuita' (libere); caricarla
    // all'ente e' bloccato finche' la continuita' e' accesa.
    bloccate: ['aggiorna', 'carica', 'conferma', 'caricaScansione', 'documentoDaRiconoscere'],
    libere: ['elenco', 'documento', 'elencoDifferite', 'salvaScansione', 'eliminaScansione'],
  },
  {
    controller: RentriXfirController,
    bloccate: ['scarica', 'valida'],
    libere: ['versioni', 'scaricaUltimaArchiviata', 'scaricaVersioneArchiviata'],
  },
  {
    controller: RentriFormulariController,
    bloccate: ['cerca', 'aggancia'],
    libere: ['rilascia'],
  },
  {
    controller: RentriModalitaLegameController,
    bloccate: ['set'],
    libere: ['get'],
  },
  {
    controller: RentriTrasmissioniController,
    bloccate: ['trasmettiDati', 'annullaTrasmissione'],
    libere: ['delFir', 'elenco', 'elencoDaTrasmettere'],
  },
]

function rotte(proto: object): string[] {
  return Object.getOwnPropertyNames(proto).filter(nome => {
    if (nome === 'constructor') return false
    const f = (proto as Record<string, unknown>)[nome]
    return typeof f === 'function' && Reflect.getMetadata(METHOD_METADATA, f) !== undefined
  })
}

const bloccata = (proto: object, nome: string): boolean =>
  Reflect.getMetadata(BLOCCATO_IN_CONTINUITA, (proto as Record<string, object>)[nome]) !== undefined

describe('Rotte RENTRI bloccate in continuita (tabella sui metadati)', () => {
  describe.each(TABELLA.map(r => [r.controller.name, r] as const))('%s', (_nome, riga) => {
    const proto = riga.controller.prototype

    it('ogni rotta e classificata, e le liste non si sovrappongono', () => {
      const dichiarate = [...riga.bloccate, ...riga.libere]
      expect(new Set(dichiarate).size).toBe(dichiarate.length)
      expect([...rotte(proto)].sort()).toEqual([...dichiarate].sort())
    })

    it.each(riga.bloccate)('%s porta @BloccatoInContinuita()', nome => {
      expect(bloccata(proto, nome)).toBe(true)
    })

    it.each(riga.libere)('%s NON e bloccata', nome => {
      expect(bloccata(proto, nome)).toBe(false)
    })
  })
})
