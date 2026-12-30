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
    const trovate: string[] = []
    const sorgenti = (readdirSync(radice, { recursive: true }) as string[]).filter(
      f => f.endsWith('.ts') && !f.endsWith('spec.ts')
    )

    for (const file of sorgenti) {
      const testo = readFileSync(join(radice, file), 'utf8')
      if (!testo.includes('codice')) continue
      const albero = ts.createSourceFile(file, testo, ts.ScriptTarget.Latest, true)
      const visita = (nodo: ts.Node): void => {
        if (ts.isNewExpression(nodo) && nodo.expression.getText().endsWith('Exception')) {
          const corpoRisposta = nodo.arguments?.[0]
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
    }

    expect(sorgenti.length).toBeGreaterThan(500)
    expect(trovate).toEqual([])
  })
})
