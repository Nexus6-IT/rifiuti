import { Type } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { MessageService, ConfirmationService } from 'primeng/api'
import { ProduttoriListComponent } from './produttori-list.component'
import { DestinatariListComponent } from './destinatari-list.component'
import { TrasportatoriListComponent } from './trasportatori-list.component'
import { RegistryService } from './registry.service'
import { AuthService } from '../../core/services/auth.service'

/**
 * Gli endpoint delle anagrafiche restituiscono TUTTE le righe: pagine e ricerca devono lavorare
 * sull'elenco intero, non ripetere le prime dieci righe.
 */
const righe = Array.from({ length: 25 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0')
  return {
    id: `r${n}`,
    ragioneSociale: `Ditta ${n}`,
    sedeLegale: { via: 'Via Roma', civico: '1', cap: '20100', comune: 'Milano', provincia: 'MI' },
    sede: { via: 'Via Roma', civico: '1', cap: '20100', comune: 'Milano', provincia: 'MI' },
  }
})

const casi: [string, Type<unknown>, string][] = [
  ['produttori', ProduttoriListComponent, 'getProduttori'],
  ['destinatari', DestinatariListComponent, 'getDestinatari'],
  ['trasportatori', TrasportatoriListComponent, 'getTrasportatori'],
]

for (const [nome, componente, metodo] of casi) {
  describe(`Elenco ${nome}: pagine e ricerca`, () => {
    let fixture: ComponentFixture<unknown>

    beforeEach(() => {
      const registry = {
        [metodo]: () => of({ items: righe, total: 25, page: 1, limit: 25, totalPages: 1 }),
      }
      TestBed.configureTestingModule({
        imports: [componente, NoopAnimationsModule],
        providers: [
          provideRouter([]),
          { provide: RegistryService, useValue: registry },
          {
            provide: AuthService,
            useValue: { currentUser: () => ({ id: 'u1', role: 'ADMIN' }) },
          },
          MessageService,
          ConfirmationService,
        ],
      })
      fixture = TestBed.createComponent(componente)
      fixture.detectChanges()
    })

    const nomi = (): string[] =>
      Array.from(
        fixture.nativeElement.querySelectorAll(`[data-testid^="${nome}-row-"]`) as NodeList
      ).map(r => (r as HTMLElement).getAttribute('data-testid')!.replace(`${nome}-row-`, ''))

    const vaiAPagina = (n: number) => {
      const bottoni = fixture.nativeElement.querySelectorAll('.p-paginator-page')
      ;(bottoni[n - 1] as HTMLElement).click()
      fixture.detectChanges()
    }

    const cerca = async (testo: string) => {
      const campo = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement
      campo.value = testo
      campo.dispatchEvent(new Event('input'))
      fixture.detectChanges()
      await fixture.whenStable()
      fixture.detectChanges()
    }

    it('la seconda pagina mostra le righe successive', () => {
      expect(nomi()[0]).toBe('r01')
      vaiAPagina(2)
      expect(nomi()[0]).toBe('r11')
      expect(nomi().length).toBe(10)
    })

    it('la ricerca guarda tutto l’elenco e riparte dalla prima pagina', async () => {
      vaiAPagina(3)
      await cerca('Ditta 1')
      // Ditta 10..19: dieci righe, tutte in prima pagina
      expect(nomi()[0]).toBe('r10')
      expect(nomi().length).toBe(10)
      await cerca('Ditta 25')
      expect(nomi()).toEqual(['r25'])
    })
  })
}
