import { TestBed } from '@angular/core/testing'
import { HttpErrorResponse } from '@angular/common/http'
import { MessageService } from 'primeng/api'
import { PaginaNonCaricataService } from './pagina-non-caricata'
import { GlobalErrorHandler } from './error-handler.service'

describe('GlobalErrorHandler: 403', () => {
  const dettaglio = (error: unknown): string | undefined => {
    spyOn(console, 'error')
    const messaggi = new MessageService()
    const add = spyOn(messaggi, 'add')
    new GlobalErrorHandler(messaggi, TestBed.inject(PaginaNonCaricataService)).handleError(
      new HttpErrorResponse({ status: 403, error })
    )
    return add.calls.mostRecent().args[0].detail
  }

  it('azienda cambiata in un altra scheda: il messaggio dell errore', () => {
    expect(
      dettaglio({ error: 'AZIENDA_CAMBIATA', message: 'Non salvato: azienda cambiata.' })
    ).toBe('Non salvato: azienda cambiata.')
  })

  it('gli altri 403 restano «Accesso negato»', () => {
    expect(dettaglio({ error: 'ALTRO', message: 'dettaglio interno' })).toBe('Accesso negato')
  })
})
