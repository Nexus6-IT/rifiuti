/**
 * I codici d'errore devono arrivare al client passando dal filtro globale, che inoltra solo `error`,
 * `message` e `details`: un codice messo in un campo diverso (`codice`) va perso.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import * as ts from 'typescript'
import { DomainException } from '../domain/shared/domain-exception'
import { HttpExceptionFilter } from '../core/filters/http-exception.filter'
import { LottoConDipendenzeError } from '../application/migrazione/annullamento/errori-annullamento'
import { comeEccezioneAnnullamento } from './admin/annullamento-import.controller'
import { RentriFirLifecycleController } from './rentri/rentri-fir-lifecycle.controller'
import { RentriNuovoDestinatarioController } from './rentri/rentri-nuovo-destinatario.controller'
import { RentriTrasbordoParzialeController } from './rentri/rentri-trasbordo-parziale.controller'

/** Il corpo che il client riceve davvero. */
function corpo(errore: unknown) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  new HttpExceptionFilter({
    setContext: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  } as any).catch(
    errore as Error,
    {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ url: '/x', method: 'POST' }),
      }),
    } as any
  )
  return res.json.mock.calls[0][0]
}

/**
 * Le eccezioni HTTP del sorgente il cui corpo ha `codice` e non `error`: letterale nella chiamata,
 * oppure variabile locale inizializzata con un letterale (il caso semplice: niente riassegnazioni,
 * spread o corpi costruiti da funzioni).
 */
function codiciPersi(file: string, testo: string): string[] {
  const albero = ts.createSourceFile(file, testo, ts.ScriptTarget.Latest, true)
  const trovate: string[] = []
  const visita = (nodo: ts.Node): void => {
    if (ts.isNewExpression(nodo) && nodo.expression.getText().endsWith('Exception')) {
      let corpoRisposta: ts.Expression | undefined = nodo.arguments?.[0]
      if (corpoRisposta && ts.isIdentifier(corpoRisposta)) {
        corpoRisposta = dichiarazioneDi(corpoRisposta)
      }
      // `as const` e `satisfies` non cambiano il corpo.
      while (
        corpoRisposta &&
        (ts.isAsExpression(corpoRisposta) || ts.isSatisfiesExpression(corpoRisposta))
      ) {
        corpoRisposta = corpoRisposta.expression
      }
      if (corpoRisposta && ts.isObjectLiteralExpression(corpoRisposta)) {
        const chiavi = corpoRisposta.properties.map(p => p.name?.getText())
        if (chiavi.includes('codice') && !chiavi.includes('error')) {
          const { line } = albero.getLineAndCharacterOfPosition(nodo.getStart())
          trovate.push(`${file}:${line + 1}`)
        }
      }
    }
    ts.forEachChild(nodo, visita)
  }
  visita(albero)
  return trovate
}

/** Il valore iniziale della variabile, cercata dai blocchi che contengono l'uso verso l'esterno. */
function dichiarazioneDi(uso: ts.Identifier): ts.Expression | undefined {
  for (let n: ts.Node = uso.parent; n; n = n.parent) {
    if (!ts.isBlock(n) && !ts.isSourceFile(n)) continue
    for (const istruzione of n.statements) {
      if (!ts.isVariableStatement(istruzione)) continue
      const d = istruzione.declarationList.declarations.find(x => x.name.getText() === uso.text)
      if (d) return d.initializer
    }
  }
  return undefined
}

const daRegola = (controller: { prototype: unknown }, regola: string) =>
  corpo(
    (controller.prototype as any).mappaErroreDominio.call(
      {},
      DomainException.businessRuleViolation(regola, 'dettaglio')
    )
  )

describe('codici d’errore attraverso il filtro globale', () => {
  it.each([
    [RentriFirLifecycleController, 'ANNOTAZIONE_ESITO_INCERTO'],
    [RentriFirLifecycleController, 'SOSTA_TECNICA_ESITO_INCERTO'],
    [RentriFirLifecycleController, 'TRASBORDO_TOTALE_ESITO_INCERTO'],
    [RentriNuovoDestinatarioController, 'NUOVO_DESTINATARIO_ESITO_INCERTO'],
    [RentriTrasbordoParzialeController, 'TRASBORDO_PARZIALE_ESITO_INCERTO'],
    [RentriTrasbordoParzialeController, 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO'],
    [RentriTrasbordoParzialeController, 'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO'],
    [RentriTrasbordoParzialeController, 'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO'],
  ])('%p: %s arriva in `error` con il messaggio', (controller, regola) => {
    expect(daRegola(controller, regola)).toMatchObject({ error: regola, message: 'dettaglio' })
  })

  it('annullamento del lotto: codice in `error`, dipendenze in `details`', () => {
    const errore = new LottoConDipendenzeError({ correzioni: 2 } as never)

    expect(corpo(comeEccezioneAnnullamento(errore))).toMatchObject({
      statusCode: 409,
      error: 'LOTTO_CON_DIPENDENZE',
      details: { dipendenze: { correzioni: 2 } },
    })
  })

  // Guardia: un'eccezione HTTP con `codice` e senza `error` perde il codice per strada.
  it('nessuna eccezione HTTP porta `codice` senza `error`', () => {
    const radice = join(__dirname, '..')
    const sorgenti = (readdirSync(radice, { recursive: true }) as string[]).filter(
      f => f.endsWith('.ts') && !f.endsWith('spec.ts')
    )
    const trovate = sorgenti.flatMap(file => {
      const testo = readFileSync(join(radice, file), 'utf8')
      return testo.includes('codice') ? codiciPersi(file, testo) : []
    })

    expect(sorgenti.length).toBeGreaterThan(500)
    expect(trovate).toEqual([])
  })

  it.each([
    ['scritto nella chiamata', `throw new ConflictException({ codice: 'X' })`, 1],
    ['in una variabile locale', `const c = { codice: 'X' }\nthrow new ConflictException(c)`, 1],
    ['con `as const`', `const c = { codice: 'X' } as const\nthrow new ConflictException(c)`, 1],
    ['con `satisfies`', `throw new ConflictException({ codice: 'X' } satisfies object)`, 1],
    ['in forma breve', `const codice = 'X'\nthrow new ConflictException({ codice })`, 1],
    ['con `error`', `const c = { codice: 'X', error: 'X' }\nnew ConflictException(c)`, 0],
    [
      'variabile omonima di un’altra funzione',
      `function a() { const c = { codice: 'X' } }\nfunction b(c: string) { new ConflictException(c) }`,
      0,
    ],
  ])('la guardia vede il corpo %s', (_caso, sorgente, attese) => {
    expect(codiciPersi('prova.ts', sorgente)).toHaveLength(attese)
  })
})
