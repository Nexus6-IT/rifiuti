import { Injector, Signal, effect, untracked } from '@angular/core'

/**
 * Esegue `azione` UNA volta, appena `consentito` e' vero: subito se lo e' gia', altrimenti quando lo
 * diventa. Serve al primo caricamento delle pagine riservate: il guard aspetta il ruolo pochi secondi
 * e poi apre comunque la pagina, quindi il ruolo puo' arrivare dopo `ngOnInit`.
 *
 * Senza permesso non parte mai; se il ruolo si rilegge, l'azione non si ripete.
 */
export function quandoConsentito(
  consentito: Signal<boolean>,
  azione: () => void,
  injector: Injector
): void {
  if (untracked(consentito)) {
    azione()
    return
  }
  const attesa = effect(
    () => {
      if (!consentito()) return
      attesa.destroy()
      untracked(azione)
    },
    { injector }
  )
}
