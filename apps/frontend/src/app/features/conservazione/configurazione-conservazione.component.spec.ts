import { HttpErrorResponse } from '@angular/common/http'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { MessageService } from 'primeng/api'
import { of, throwError } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { bottone, q, stabilizza } from '../clienti/tabelle/tabelle-test-utils'
import { ConfigurazioneConservazioneComponent } from './configurazione-conservazione.component'
import { ConfigurazioneConservazioneService } from './configurazione-conservazione.service'
import {
  ConfigurazioneConservazione,
  IN_PRODUZIONE,
  conservatoriOfferti,
} from './conservazione.model'

const PASSI = [
  'CONTRATTO_CONSERVATORE',
  'ATTO_NOMINA_RESPONSABILE',
  'CLASSI_DOCUMENTALI_CONFIGURATE',
  'DPA_ACCETTATO',
]
const passiTutti = Object.fromEntries(PASSI.map(p => [p, { il: '2026-12-01T10:00:00Z', da: 'u1' }]))

const configurata: ConfigurazioneConservazione = {
  conservatore: 'fake',
  ambiente: 'TEST',
  credenzialiImpostate: true,
  idArchivio: 'ARCH-0',
  classiDocumentali: { REGISTRO: 'cl-reg' },
  tipiAttivi: ['REGISTRO'],
  responsabileNome: 'Mario Rossi',
  responsabileRuolo: 'Responsabile',
  onboarding: {},
  passiOnboarding: PASSI,
  versamentoAttivo: false,
  dataInizio: '2026-01-01',
  verificataIl: null,
  ultimoEsitoVerifica: null,
  versione: 2,
  modificatoIl: '2026-12-01T10:00:00Z',
  conservatoriDisponibili: ['fake', 'aruba'],
}

describe('ConfigurazioneConservazioneComponent', () => {
  let fixture: ComponentFixture<ConfigurazioneConservazioneComponent>
  let servizio: jasmine.SpyObj<ConfigurazioneConservazioneService>

  async function crea(
    ruolo: string,
    iniziale: ConfigurazioneConservazione | 'assente' = configurata,
    produzione = false
  ): Promise<void> {
    servizio = jasmine.createSpyObj('ConfigurazioneConservazioneService', [
      'leggi',
      'salva',
      'verifica',
      'impostaVersamentoAttivo',
    ])
    servizio.leggi.and.returnValue(
      iniziale === 'assente'
        ? throwError(
            () =>
              new HttpErrorResponse({
                status: 404,
                error: { error: 'CONFIGURAZIONE_ASSENTE', message: 'assente' },
              })
          )
        : of(iniziale)
    )
    await TestBed.configureTestingModule({
      imports: [ConfigurazioneConservazioneComponent],
      providers: [
        provideNoopAnimations(),
        MessageService,
        { provide: IN_PRODUZIONE, useValue: produzione },
        { provide: ConfigurazioneConservazioneService, useValue: servizio },
        { provide: AuthService, useValue: { currentUser: () => ({ role: ruolo }) } },
      ],
    }).compileComponents()
    fixture = TestBed.createComponent(ConfigurazioneConservazioneComponent)
    await stabilizza(fixture)
  }

  const scrivi = async (id: string, valore: string) => {
    const el = q<HTMLInputElement>(id)!
    el.value = valore
    el.dispatchEvent(new Event('input', { bubbles: true }))
    await stabilizza(fixture)
  }

  afterEach(() => fixture?.destroy())

  it('mostra il testo fisso e dice che i FIR cartacei sono fuori (D4)', async () => {
    await crea('ADMIN')
    expect(q('cons-testo-fisso')?.textContent).toContain(
      'WasteFlow prepara e invia i pacchetti al tuo conservatore. La conservazione a norma la fa il conservatore con cui hai il contratto.'
    )
    const nota = q('cons-nota-fir-cartacei')?.textContent ?? ''
    expect(nota).toContain('FIR cartacei')
    expect(nota).toContain('originale cartaceo')
  })

  it('non chiama mai «conservazione a norma» l archivio di WasteFlow', async () => {
    await crea('ADMIN')
    const testo = document.body.textContent ?? ''
    const senzaFissa = testo.replace(
      'La conservazione a norma la fa il conservatore con cui hai il contratto.',
      ''
    )
    expect(senzaFissa.toLowerCase()).not.toContain('a norma')
  })

  it('senza configurazione (404): modulo vuoto da compilare, nessuna verifica ne interruttore', async () => {
    await crea('ADMIN', 'assente')
    expect(q('cons-non-configurata')).not.toBeNull()
    expect(q('cons-verifica')).toBeNull()
    expect(q('cons-versamento')).toBeNull()
  })

  it('le credenziali non sono mai precompilate: «impostate» e campi vuoti', async () => {
    await crea('ADMIN')
    expect(q('cons-credenziali-impostate')?.textContent).toContain('impostate')
    expect(q<HTMLInputElement>('cons-utente')!.value).toBe('')
    expect(q<HTMLInputElement>('cons-password')!.value).toBe('')
  })

  it('«sostituisci»: le credenziali partono solo se compilate, senza restano fuori dal corpo', async () => {
    await crea('ADMIN')
    servizio.salva.and.returnValue(of(configurata))
    bottone('cons-salva')!.click()
    await stabilizza(fixture)
    expect('credenziali' in servizio.salva.calls.mostRecent().args[0]).toBeFalse()

    await scrivi('cons-utente', 'utente-1')
    await scrivi('cons-password', 'segreto-1')
    bottone('cons-salva')!.click()
    await stabilizza(fixture)
    expect(servizio.salva.calls.mostRecent().args[0].credenziali).toEqual({
      utente: 'utente-1',
      password: 'segreto-1',
    })
    // Dopo il salvataggio i campi si svuotano: il server non le restituisce.
    expect(q<HTMLInputElement>('cons-password')!.value).toBe('')
  })

  it('il salvataggio manda versione, archivio e tipi attivi', async () => {
    await crea('ADMIN')
    servizio.salva.and.returnValue(of(configurata))
    bottone('cons-salva')!.click()
    await stabilizza(fixture)
    expect(servizio.salva.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({
        conservatore: 'fake',
        ambiente: 'TEST',
        idArchivio: 'ARCH-0',
        tipiAttivi: ['REGISTRO'],
        versione: 2,
        dataInizio: '2026-01-01',
      })
    )
  })

  it('alla creazione le credenziali sono obbligatorie: nessuna chiamata senza', async () => {
    await crea('ADMIN', 'assente')
    await scrivi('cons-archivio', 'ARCH-0')
    bottone('cons-salva')!.click()
    await stabilizza(fixture)
    expect(servizio.salva).not.toHaveBeenCalled()
    expect(q('cons-errore')?.textContent).toContain('credenziali')
  })

  it('interruttore disabilitato senza verifica', async () => {
    await crea('ADMIN', { ...configurata, onboarding: passiTutti })
    expect(q('cons-versamento')?.querySelector('input')?.disabled).toBeTrue()
  })

  it('interruttore disabilitato con verifica ma checklist incompleta', async () => {
    await crea('ADMIN', {
      ...configurata,
      verificataIl: '2026-12-02T10:00:00Z',
      onboarding: { DPA_ACCETTATO: { il: '2026-12-01T10:00:00Z', da: null } },
    })
    expect(q('cons-versamento')?.querySelector('input')?.disabled).toBeTrue()
  })

  it('interruttore abilitato con verifica e checklist completa', async () => {
    await crea('ADMIN', {
      ...configurata,
      verificataIl: '2026-12-02T10:00:00Z',
      onboarding: passiTutti,
    })
    expect(q('cons-versamento')?.querySelector('input')?.disabled).toBeFalse()
  })

  it('il passo della checklist manda solo quel passo e la versione', async () => {
    await crea('ADMIN')
    servizio.salva.and.returnValue(of(configurata))
    q<HTMLInputElement>('cons-passo-DPA_ACCETTATO')!.click()
    await stabilizza(fixture)
    const dati = servizio.salva.calls.mostRecent().args[0]
    expect(dati.onboarding).toEqual({ DPA_ACCETTATO: true })
    expect(dati.versione).toBe(2)
    expect('credenziali' in dati).toBeFalse()
  })

  it('accensione: PATCH con attivo e versione; il 409 NON_VERIFICATA e in italiano', async () => {
    await crea('ADMIN', {
      ...configurata,
      verificataIl: '2026-12-02T10:00:00Z',
      onboarding: passiTutti,
    })
    servizio.impostaVersamentoAttivo.and.returnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { error: 'NON_VERIFICATA', message: 'Not verified' },
          })
      )
    )
    q('cons-versamento')!.querySelector('input')!.click()
    await stabilizza(fixture)
    expect(servizio.impostaVersamentoAttivo).toHaveBeenCalledWith(true, 2)
    expect(q('cons-errore')?.textContent).toContain('verifica la connessione')
    expect(q('cons-errore')?.textContent).not.toContain('Not verified')
  })

  it('verifica: esito mostrato e, se non riuscita, il dettaglio', async () => {
    await crea('ADMIN')
    servizio.verifica.and.returnValue(
      of({
        esito: { ok: false, dettaglio: 'Archivio inesistente' },
        configurazione: { ...configurata, ultimoEsitoVerifica: 'Archivio inesistente' },
      })
    )
    bottone('cons-verifica')!.click()
    await stabilizza(fixture)
    expect(q('cons-esito-ko')?.textContent).toContain('Archivio inesistente')
  })

  it('un utente non amministratore non puo modificare', async () => {
    await crea('USER')
    expect(bottone('cons-salva')?.disabled).toBeTrue()
    expect(q<HTMLInputElement>('cons-archivio')!.disabled).toBeTrue()
  })

  it('senza configurazione, in collaudo si offre anche il fake', async () => {
    await crea('ADMIN', 'assente', false)
    const valori = Array.from(
      document.body.querySelectorAll<HTMLOptionElement>('[data-testid="cons-conservatore"] option')
    ).map(o => o.value)
    expect(valori).toContain('fake')
    expect(valori).toContain('aruba')
  })

  it('senza configurazione, in produzione il fake non si offre', async () => {
    await crea('ADMIN', 'assente', true)
    const valori = Array.from(
      document.body.querySelectorAll<HTMLOptionElement>('[data-testid="cons-conservatore"] option')
    ).map(o => o.value)
    expect(valori).toEqual(['aruba'])
  })

  it('conservatoriOfferti: fake solo fuori produzione', () => {
    expect(conservatoriOfferti(false)).toEqual(['fake', 'aruba'])
    expect(conservatoriOfferti(true)).toEqual(['aruba'])
  })
})
