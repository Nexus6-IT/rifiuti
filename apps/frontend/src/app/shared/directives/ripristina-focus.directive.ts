import { Directive, Input, OnChanges, SimpleChanges } from '@angular/core'
import { catturaFocus } from '../utils/ripristina-focus'

/**
 * Su un `p-dialog`: `[appRipristinaFocus]="visible"`. All'apertura ricorda il pulsante che ha il
 * focus, alla chiusura glielo riporta. PrimeNG 17 sposta il focus dentro il dialog ma alla chiusura
 * non lo restituisce: dopo Esc o «Chiudi» chi usa la tastiera ripartirebbe dall'inizio della pagina.
 *
 * Se il dialog sta in un `@if`, la direttiva va su un elemento che resta. `appRipristinaFocusOrigine`: `data-testid`
 * del pulsante che apre, per quando il focus non e' piu' su di lui (un pulsante in caricamento e' disabilitato).
 */
@Directive({ selector: '[appRipristinaFocus]', standalone: true })
export class RipristinaFocusDirective implements OnChanges {
  @Input('appRipristinaFocus') aperto: boolean | null | undefined = false

  @Input('appRipristinaFocusOrigine') origine: string | null | undefined = null

  private ripristina: (() => () => boolean) | null = null
  /** L'ultimo ritorno avviato: se la finestra si riapre prima che avvenga, vale ancora lo stesso pulsante. */
  private ritorno: { annulla: () => boolean; ripristina: () => () => boolean } | null = null

  ngOnChanges(cambi: SimpleChanges): void {
    if (!cambi['aperto']) return
    if (this.aperto) {
      // Riaperta prima che il focus tornasse indietro: non lo si porta via alla finestra nuova.
      if (this.ritorno?.annulla()) this.ripristina = this.ritorno.ripristina
      this.ritorno = null
      this.ripristina ??= catturaFocus(this.origine ?? undefined)
    } else if (this.ripristina) {
      const r = this.ripristina
      this.ripristina = null
      this.ritorno = { annulla: r(), ripristina: r }
    }
  }
}
