import { Component, inject } from '@angular/core'
import { RouterOutlet } from '@angular/router'
import { ToastModule } from 'primeng/toast'
import { AuthService } from './core/services/auth.service'
import { ScritturaBloccataDialogComponent } from './shared/components/scrittura-bloccata-dialog.component'
import { LoadingComponent } from './shared/components/loading.component'

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, ToastModule, LoadingComponent, ScritturaBloccataDialogComponent],
  template: `
    <router-outlet></router-outlet>
    <p-toast></p-toast>
    <app-loading></app-loading>
    <app-scrittura-bloccata-dialog />
  `,
})
export class AppComponent {
  constructor() {
    // Creato subito: ricorda l'azienda e l'utente con cui la scheda e' stata caricata.
    inject(AuthService)
  }
}
