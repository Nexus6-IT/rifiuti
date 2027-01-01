import { Dialog } from 'primeng/dialog'
import { DomHandler } from 'primeng/dom'

/**
 * Salvaguardia globale fra uno spec e l'altro (Jasmine esegue gli hook di primo livello per
 * ogni spec di ogni file).
 *
 * PERCHE': PrimeNG monta dialog, maschere, overlay e toast direttamente in `document.body`,
 * fuori dal fixture. Uno spec che apre un dialog e non lo chiude (o non distrugge il fixture)
 * lascia li' `.p-dialog-mask` & co.; con l'ordine casuale quei residui finiscono davanti agli
 * spec successivi, che cercano `.p-dialog` con `document.querySelector` o si aspettano che
 * `document.activeElement` sia un loro elemento. Il difetto compare solo con certi semi, e si
 * aggrava ad ogni spec nuovo. Qui si riparte ogni volta da un body pulito e senza focus.
 *
 * Si pulisce in `beforeEach` (dopo il teardown del TestBed dello spec precedente), non in
 * `afterEach`, cosi' non si strappa il DOM a un fixture ancora vivo.
 */
const RESIDUI_PRIMENG = [
  '.p-dialog-mask',
  '.p-dialog',
  '.p-overlay',
  '.p-component-overlay',
  '.p-toast',
  '.p-confirm-dialog',
  '.p-confirm-popup',
  '.p-tooltip',
  '.p-datepicker-panel',
  '.p-sidebar-mask',
  '.p-menu-overlay',
  '.p-tieredmenu-overlay',
].join(',')

beforeEach(() => {
  document.body.querySelectorAll(RESIDUI_PRIMENG).forEach(el => el.remove())
  document.body.classList.remove('p-overflow-hidden')
  const attivo = document.activeElement as HTMLElement | null
  if (attivo && attivo !== document.body) attivo.blur()
})

/**
 * All'apertura `p-dialog` mette il focus sul primo campo con un timer di 150 ms, anche con le
 * animazioni spente. Su un runner lento il timer scadeva a meta' di un test e rubava il focus
 * appena controllato. Qui e' un microtask: dopo la change detection, prima di ogni timer.
 * Un dialog che sceglie da se' il campo iniziale deve avere `[focusOnShow]="false"`.
 */
beforeAll(() => {
  Dialog.prototype.focus = function (this: Dialog, contenuto?: HTMLElement) {
    const el = contenuto ?? this.contentViewChild?.nativeElement
    const campo =
      DomHandler.getFocusableElement(el, '[autofocus]') || DomHandler.getFocusableElement(el)
    const piede = this.footerViewChild?.nativeElement
    if (campo) queueMicrotask(() => (campo as HTMLElement).focus())
    else if (piede && el !== piede) this.focus(piede)
  }
})

/** L'ordine fra i due spec e' casuale: ciascuno verifica il body, poi lascia un menu aperto. */
describe('pulizia fra uno spec e l’altro', () => {
  const MENU = '.p-menu-overlay, .p-tieredmenu-overlay'
  for (const classe of ['p-menu-overlay', 'p-tieredmenu-overlay']) {
    it(`il menu lasciato aperto da un altro spec non resta nel body (${classe})`, () => {
      expect(document.body.querySelectorAll(MENU).length).toBe(0)
      const menu = document.createElement('div')
      menu.className = classe
      document.body.appendChild(menu)
    })
  }
})
