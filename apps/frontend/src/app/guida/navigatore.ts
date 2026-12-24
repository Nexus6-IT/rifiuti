import { InjectionToken } from '@angular/core'

/** Vero sotto webdriver (test automatici): invito e tour del guscio non partono da soli. */
export const navigatoreAutomatico = new InjectionToken<() => boolean>('NAVIGATORE_AUTOMATICO', {
  providedIn: 'root',
  factory: () => () => navigator.webdriver === true,
})
