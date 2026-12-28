import { fakeAsync, tick, TestBed, discardPeriodicTasks } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { provideRouter, Router } from '@angular/router'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { NotificationBellComponent } from './notification-bell.component'

describe('NotificationBellComponent: polling', () => {
  it('dopo due ricreazioni (passaggi dei 992px) resta un solo polling attivo', fakeAsync(() => {
    TestBed.configureTestingModule({
      imports: [NotificationBellComponent, HttpClientTestingModule],
    })
    const http = TestBed.inject(HttpTestingController)

    const crea = () => {
      const f = TestBed.createComponent(NotificationBellComponent)
      f.detectChanges()
      return f
    }
    const a = crea()
    a.destroy()
    const b = crea()
    b.destroy()
    const c = crea()
    // Le tre richieste iniziali: si chiudono.
    http.match(r => r.url.endsWith('/unread-count')).forEach(r => r.flush({ count: 0 }))

    tick(30000)
    expect(http.match(r => r.url.endsWith('/unread-count')).length).toBe(1)

    c.destroy()
    tick(30000)
    http.expectNone(r => r.url.endsWith('/unread-count'))
    discardPeriodicTasks()
  }))
})

describe('NotificationBellComponent: collegamento della notifica', () => {
  let http: HttpTestingController
  let router: Router

  const notifica = (actionUrl?: string, type = 'COPIE_RENTRI_DA_GESTIRE') => ({
    id: 'n1',
    type,
    title: 'T',
    message: 'M',
    severity: 'INFO',
    read: false,
    createdAt: new Date().toISOString(),
    actionUrl,
  })

  const monta = async (n: ReturnType<typeof notifica>) => {
    TestBed.configureTestingModule({
      imports: [NotificationBellComponent, HttpClientTestingModule],
      providers: [provideRouter([]), provideNoopAnimations()],
    })
    http = TestBed.inject(HttpTestingController)
    router = TestBed.inject(Router)
    const f = TestBed.createComponent(NotificationBellComponent)
    f.detectChanges()
    http.match(r => r.url.endsWith('/unread-count')).forEach(r => r.flush({ count: 1 }))
    const cmp = f.componentInstance as unknown as {
      apri(n: unknown): Promise<void>
      notifications: { set(v: unknown[]): void }
    }
    cmp.notifications.set([n])
    return { f, cmp }
  }

  const chiudiRichieste = async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
      http.match(r => r.url.endsWith('/mark-read')).forEach(r => r.flush({}))
      http.match(r => r.url.endsWith('/unread-count')).forEach(r => r.flush({ count: 0 }))
      http
        .match(r => r.method === 'GET' && r.url.endsWith('/notifications'))
        .forEach(r => r.flush([]))
    }
  }

  it('dal pannello si arriva alla pagina di tutte le notifiche', async () => {
    const { f } = await monta(notifica())
    ;(f.nativeElement as HTMLElement).querySelector('button')!.click()
    f.detectChanges()
    const link = document.querySelector('[data-testid="notifiche-tutte"]')
    expect(link?.getAttribute('href')).toBe('/notifications')
    await chiudiRichieste()
    f.destroy()
  })

  it('il clic su una notifica con percorso interno la segna letta e naviga', async () => {
    const { cmp } = await monta(notifica('/conservazione/pacchetti/p1'))
    const naviga = spyOn(router, 'navigateByUrl').and.resolveTo(true)
    const p = cmp.apri(notifica('/conservazione/pacchetti/p1'))
    await chiudiRichieste()
    await p
    expect(naviga).toHaveBeenCalledWith('/conservazione/pacchetti/p1')
  })

  it('con un indirizzo esterno la segna letta ma non naviga', async () => {
    for (const u of ['https://altro.example/x', '//altro.example/x', 'javascript:alert(1)']) {
      TestBed.resetTestingModule()
      const { cmp } = await monta(notifica(u))
      const naviga = spyOn(router, 'navigateByUrl').and.resolveTo(true)
      const p = cmp.apri(notifica(u))
      await chiudiRichieste()
      await p
      expect(naviga).not.toHaveBeenCalled()
    }
  })

  it('senza collegamento resta il comportamento attuale: segna letta, nessuna navigazione', async () => {
    const { cmp } = await monta(notifica(undefined))
    const naviga = spyOn(router, 'navigateByUrl').and.resolveTo(true)
    const p = cmp.apri(notifica(undefined))
    await chiudiRichieste()
    await p
    expect(naviga).not.toHaveBeenCalled()
  })

  it("l'icona segue il tipo, con ripiego sulla gravità", async () => {
    const { f } = await monta(notifica('/x', 'COPIE_RENTRI_DA_GESTIRE'))
    f.detectChanges()
    const cmp = f.componentInstance as unknown as { icona(n: unknown): string }
    expect(cmp.icona(notifica('/x', 'COPIE_RENTRI_DA_GESTIRE'))).toBe('pi pi-copy')
    expect(cmp.icona({ ...notifica('/x', 'NUOVO'), severity: 'ERROR' })).toBe('pi pi-times-circle')
  })
})
