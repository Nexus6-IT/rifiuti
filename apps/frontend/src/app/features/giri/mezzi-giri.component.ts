/** «Mezzi»: portata e ADR degli automezzi, raggiungibili anche senza il modulo pese. */
import { Component } from '@angular/core'
import { AutomezziComponent } from '../pese/automezzi.component'

@Component({
  selector: 'app-mezzi-giri',
  standalone: true,
  imports: [AutomezziComponent],
  template: `
    <section class="page pagina-lavoro">
      <header class="page-header">
        <div class="page-header__titles">
          <h1 class="page-title">Mezzi</h1>
          <p class="page-subtitle">
            Portata e abilitazione ADR servono a proporre i giri: un mezzo senza portata accetta
            qualsiasi carico.
          </p>
        </div>
      </header>
      <div data-guida="mezzi.elenco"><app-pese-automezzi /></div>
    </section>
  `,
})
export class MezziGiriComponent {}
