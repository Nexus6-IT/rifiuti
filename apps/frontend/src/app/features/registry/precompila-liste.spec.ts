/**
 * «Censisci» dal FIR (H7, pila 9): le tre liste anagrafiche aprono il dialog gia' compilato se lo
 * stato del router e' ben formato, ignorano lo stato malformato e offrono «Torna al FIR» solo verso
 * un percorso interno `/fir/<id>`.
 */
import { TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { Router } from '@angular/router'
import { of } from 'rxjs'
import { ConfirmationService, MessageService } from 'primeng/api'
import { AuthService } from '../../core/services/auth.service'
import { RegistryService } from './registry.service'
import { ProduttoriListComponent } from './produttori-list.component'
import { TrasportatoriListComponent } from './trasportatori-list.component'
import { DestinatariListComponent } from './destinatari-list.component'

type Lista = ProduttoriListComponent | TrasportatoriListComponent | DestinatariListComponent

const PRECOMPILA = {
  ragioneSociale: 'Acme SRL',
  partitaIva: '12345678903',
  codiceFiscale: '',
  indirizzo: 'Via Roma 12, 00100 Roma RM',
  ritorno: '/fir/fir-1',
}

const CASI = [
  { nome: 'produttori', tipo: ProduttoriListComponent, lista: 'getProduttori' },
  { nome: 'trasportatori', tipo: TrasportatoriListComponent, lista: 'getTrasportatori' },
  { nome: 'destinatari', tipo: DestinatariListComponent, lista: 'getDestinatari' },
] as const

describe('«Censisci» dal FIR: liste anagrafiche', () => {
  const statoIniziale = history.state

  afterEach(() => history.replaceState(statoIniziale, ''))

  for (const caso of CASI) {
    describe(caso.nome, () => {
      function crea(role = 'ADMIN') {
        const registry = jasmine.createSpyObj<RegistryService>('RegistryService', [
          caso.lista,
        ] as never)
        ;(registry as never as Record<string, jasmine.Spy>)[caso.lista].and.returnValue(
          of({ items: [], total: 0, page: 1, limit: 10, totalPages: 0 })
        )
        TestBed.configureTestingModule({
          imports: [caso.tipo, NoopAnimationsModule],
          providers: [
            { provide: RegistryService, useValue: registry },
            {
              provide: AuthService,
              useValue: { currentUser: () => ({ id: 'u1', email: 'u@e.it', role }) },
            },
            MessageService,
            ConfirmationService,
          ],
        })
        const fixture = TestBed.createComponent(caso.tipo as never) as {
          componentInstance: Lista
          detectChanges(): void
          nativeElement: HTMLElement
        }
        fixture.detectChanges()
        return { fixture, c: fixture.componentInstance as Lista & { formData: never } }
      }
      const form = (c: Lista) =>
        (c as unknown as { formData: { ragioneSociale: string; partitaIVA?: string } }).formData

      it('con lo stato ben formato apre il dialog gia compilato', () => {
        history.replaceState({ precompila: PRECOMPILA }, '')
        const { c } = crea()
        expect(c.displayDialog).toBeTrue()
        expect(c.editMode).toBeFalse()
        expect(form(c).ragioneSociale).toBe('Acme SRL')
        expect(form(c).partitaIVA).toBe('12345678903')
        expect(c.ritornoFir).toBe('/fir/fir-1')
        // Consumato: un ricaricamento non riapre il dialog.
        expect(history.state?.precompila).toBeUndefined()
      })

      it("mostra l'indirizzo del FIR come testo di riferimento, senza compilare i campi della sede", () => {
        history.replaceState({ precompila: PRECOMPILA }, '')
        const { fixture, c } = crea()
        expect(c.indirizzoRiferimento).toBe('Via Roma 12, 00100 Roma RM')
        fixture.detectChanges()
        const el = document.body.querySelector(`[data-testid="${caso.nome}-indirizzo-riferimento"]`)
        expect(el?.textContent).toContain('Via Roma 12, 00100 Roma RM')
        const sede = (
          c as unknown as {
            formData: { sedeLegale?: Record<string, string>; sede?: Record<string, string> }
          }
        ).formData
        for (const v of Object.values(sede.sedeLegale ?? sede.sede ?? {})) expect(v ?? '').toBe('')
      })

      it('senza indirizzo non compare il riferimento', () => {
        history.replaceState({ precompila: { ...PRECOMPILA, indirizzo: '' } }, '')
        const { fixture, c } = crea()
        fixture.detectChanges()
        expect(c.indirizzoRiferimento).toBe('')
        expect(
          document.body.querySelector(`[data-testid="${caso.nome}-indirizzo-riferimento"]`)
        ).toBeNull()
      })

      it('il riferimento si azzera aprendo un nuovo dialog normale', () => {
        history.replaceState({ precompila: PRECOMPILA }, '')
        const { c } = crea()
        c.showCreateDialog()
        expect(c.indirizzoRiferimento).toBe('')
      })

      it('con lo stato malformato non apre nulla', () => {
        history.replaceState({ precompila: { ...PRECOMPILA, ragioneSociale: 42 } }, '')
        const { c } = crea()
        expect(c.displayDialog).toBeFalse()
        expect(c.ritornoFir).toBeNull()
      })

      it('un ritorno esterno invalida tutto lo stato', () => {
        history.replaceState(
          { precompila: { ...PRECOMPILA, ritorno: 'https://evil.example/' } },
          ''
        )
        const { c } = crea()
        expect(c.displayDialog).toBeFalse()
        expect(c.ritornoFir).toBeNull()
      })

      it('senza permesso di gestione non apre il dialog', () => {
        history.replaceState({ precompila: PRECOMPILA }, '')
        const { c } = crea('VIEWER')
        expect(c.displayDialog).toBeFalse()
      })

      it('«Torna al FIR» compare solo dopo il salvataggio e naviga al percorso interno', () => {
        history.replaceState({ precompila: PRECOMPILA }, '')
        const { fixture, c } = crea()
        const tid = `[data-testid="${caso.nome}-torna-al-fir"]`
        expect(fixture.nativeElement.querySelector(tid)).toBeNull()

        c.salvatoPerFir = true
        fixture.detectChanges()
        expect(fixture.nativeElement.querySelector(tid)).not.toBeNull()

        const router = TestBed.inject(Router)
        const nav = spyOn(router, 'navigateByUrl').and.resolveTo(true)
        c.tornaAlFir()
        expect(nav).toHaveBeenCalledWith('/fir/fir-1')
      })
    })
  }
})
