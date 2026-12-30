import { HttpClientTestingModule } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { MessageService } from 'primeng/api'
import { routes } from '../app.routes'
import { LayoutComponent } from '../shared/components/layout.component'
import { GuidaPagina, RuoloGuida } from './modello'
import { ESONERI_GUIDA, REGISTRO_GUIDA } from './registro'
import { controllaLinguaggio } from './testing/linguaggio'
import { RottaReale, rotteReali } from './testing/rotte'

interface VoceMenu {
  label: string
  route: string
  ruoli?: RuoloGuida[]
}

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

/** Le voci del menu laterale, con i ruoli che le vedono. */
function vociMenu(layout: LayoutComponent): VoceMenu[] {
  return [
    ...[...layout.navMain, ...layout.navAnagrafiche, ...layout.navImpostazioni].map(v => {
      const voce = v as { adminOnly?: boolean; superAdminOnly?: boolean; operativoOnly?: boolean }
      const ruoli: RuoloGuida[] | undefined = voce.superAdminOnly
        ? ['SUPER_ADMIN']
        : voce.adminOnly
          ? AMMINISTRATORI
          : voce.operativoOnly
            ? [...AMMINISTRATORI, 'OPERATOR']
            : undefined
      return { label: v.label, route: v.route, ruoli }
    }),
    // Voci scritte direttamente nel template del guscio.
    { label: 'Abbonamento', route: '/abbonamento', ruoli: ['SUPER_ADMIN'] },
    { label: 'Tenant', route: '/admin/tenants', ruoli: AMMINISTRATORI },
    { label: 'Le mie aziende', route: '/admin/tenants', ruoli: AMMINISTRATORI },
    { label: 'Utenti', route: '/admin/utenti', ruoli: AMMINISTRATORI },
    { label: 'Stato del sistema', route: '/admin/stato-sistema', ruoli: ['SUPER_ADMIN'] },
    {
      label: 'Riconciliazione import',
      route: '/admin/riconciliazione-import',
      ruoli: ['SUPER_ADMIN'],
    },
  ]
}

const insieme = (v: string | string[] | undefined): string => [v ?? []].flat().sort().join(',')

describe('copertura della guida', () => {
  let rotte: RottaReale[]
  let schede: GuidaPagina[]
  let menu: VoceMenu[]

  beforeAll(async () => {
    rotte = await rotteReali(routes)
    schede = await Promise.all(REGISTRO_GUIDA.map(v => v.carica()))
  })

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    menu = vociMenu(TestBed.createComponent(LayoutComponent).componentInstance)
  })

  const modelli = (): string[] => REGISTRO_GUIDA.flatMap(v => [v.rotta, ...(v.alias ?? [])])

  it('vede le rotte vere dell app (sanità)', () => {
    expect(rotte.length).toBeGreaterThan(70)
  })

  it('ogni rotta ha una scheda o un esonero motivato', () => {
    const coperte = new Set([...modelli(), ...ESONERI_GUIDA.map(e => e.rotta)])
    expect(rotte.map(r => r.percorso).filter(p => !coperte.has(p))).toEqual([])
    expect(ESONERI_GUIDA.filter(e => e.motivo.trim().length < 10).map(e => e.rotta)).toEqual([])
  })

  it('nessuna scheda o esonero orfano o doppio', () => {
    const vere = new Set([...rotte.map(r => r.percorso), '@guscio'])
    const tutte = [...modelli(), ...ESONERI_GUIDA.map(e => e.rotta)]
    expect(tutte.filter(r => !vere.has(r))).toEqual([])
    expect(tutte.filter((r, i) => tutte.indexOf(r) !== i)).toEqual([])
  })

  it('la rotta scritta nella scheda è quella del registro', () => {
    expect(schede.map(s => s.rotta)).toEqual(REGISTRO_GUIDA.map(v => v.rotta))
  })

  it('il modulo della scheda è quello della rotta, e le pagine di piattaforma restano del SUPER_ADMIN', () => {
    const problemi: string[] = []
    for (const s of schede) {
      const rotta = rotte.find(r => r.percorso === s.rotta)
      if (!rotta) continue
      if (insieme(s.modulo) !== insieme(rotta.moduli)) {
        problemi.push(`${s.rotta}: modulo ${insieme(s.modulo)} invece di ${insieme(rotta.moduli)}`)
      }
      if (rotta.soloSuperAdmin && insieme(s.ruoli) !== 'SUPER_ADMIN') {
        problemi.push(`${s.rotta}: pagina riservata al SUPER_ADMIN`)
      }
    }
    expect(problemi).toEqual([])
  })

  it('le voci di menu e i ruoli delle schede combaciano col menu', () => {
    const problemi: string[] = []
    const etichette = new Set(menu.map(v => v.label))
    for (const s of schede.filter(s => s.rotta !== '@guscio')) {
      const voce = REGISTRO_GUIDA.find(v => v.rotta === s.rotta)!
      const sue = menu.filter(v => [voce.rotta, ...(voce.alias ?? [])].includes(v.route))
      for (const v of sue) {
        if (!s.vociDiMenu.includes(v.label)) problemi.push(`${s.rotta}: manca la voce "${v.label}"`)
        if (v.ruoli && !(s.ruoli ?? []).every(r => v.ruoli!.includes(r))) {
          problemi.push(`${s.rotta}: ruoli più larghi della voce di menu "${v.label}"`)
        }
        if (v.ruoli && !s.ruoli)
          problemi.push(`${s.rotta}: mancano i ruoli (${v.ruoli.join(', ')})`)
      }
      for (const nome of s.vociDiMenu) {
        if (!etichette.has(nome)) problemi.push(`${s.rotta}: "${nome}" non è una voce di menu`)
      }
      if (!s.vociDiMenu.length && !s.comeSiArriva) problemi.push(`${s.rotta}: manca comeSiArriva`)
    }
    expect(problemi).toEqual([])
  })

  it('le schede collegate esistono', () => {
    const note = new Set(REGISTRO_GUIDA.map(v => v.rotta))
    expect(
      schede.flatMap(s =>
        (s.collegate ?? []).filter(r => !note.has(r)).map(r => `${s.rotta} -> ${r}`)
      )
    ).toEqual([])
  })

  it('i testi rispettano le regole di linguaggio', () => {
    expect(schede.flatMap(controllaLinguaggio)).toEqual([])
  })
})
