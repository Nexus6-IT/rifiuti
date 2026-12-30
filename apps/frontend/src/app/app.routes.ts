import { Routes } from '@angular/router'
import { authGuard } from './core/guards/auth.guard'
import { superAdminGuard } from './core/guards/super-admin.guard'
import { confermaUscitaGuard } from './core/guards/conferma-uscita.guard'
import { moduloGuard } from './core/guards/modulo.guard'
import type { PianificazioneGiriComponent } from './features/giri/pianificazione-giri.component'

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login.component').then(m => m.LoginComponent),
  },
  {
    // Richiesta di accesso (lead capture): il form pubblico NON crea più un
    // tenant/utente. Un consulente attiva la prova guidata (TRIAL) via admin.
    path: 'richiedi-accesso',
    loadComponent: () =>
      import('./features/auth/signup/signup.component').then(m => m.AccessRequestComponent),
  },
  {
    // Alias storico: /signup → /richiedi-accesso
    path: 'signup',
    redirectTo: 'richiedi-accesso',
    pathMatch: 'full',
  },
  {
    // Riceve i token dopo il login SAML/Keycloak (rotta pubblica)
    path: 'auth/callback',
    loadComponent: () =>
      import('./features/auth/auth-callback.component').then(m => m.AuthCallbackComponent),
  },
  {
    // Verifica pubblica delle firme del FIR: e' l'URL del QR stampato sul PDF (rotta pubblica,
    // senza authGuard: la apre chiunque scansioni il codice).
    path: 'verify/:firId',
    loadComponent: () =>
      import('./features/verify/verify-signatures/verify-signatures.component').then(
        m => m.VerifySignaturesComponent
      ),
  },
  {
    // Pagine legali pubbliche (ToS, Privacy, DPA) — senza authGuard
    path: 'legal/termini',
    loadComponent: () =>
      import('./features/legal/legal-page.component').then(m => m.LegalPageComponent),
    data: { page: 'termini' },
  },
  {
    path: 'legal/privacy',
    loadComponent: () =>
      import('./features/legal/legal-page.component').then(m => m.LegalPageComponent),
    data: { page: 'privacy' },
  },
  {
    path: 'legal/dpa',
    loadComponent: () =>
      import('./features/legal/legal-page.component').then(m => m.LegalPageComponent),
    data: { page: 'dpa' },
  },
  {
    path: '',
    loadComponent: () =>
      import('./shared/components/layout.component').then(m => m.LayoutComponent),
    canActivate: [authGuard],
    children: [
      {
        path: '',
        redirectTo: 'dashboard',
        pathMatch: 'full',
      },
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./features/dashboard/dashboard-page/dashboard-page.component').then(
            m => m.DashboardPageComponent
          ),
      },
      {
        path: 'fir',
        canActivate: [moduloGuard],
        data: { modulo: 'fir' },
        loadComponent: () =>
          import('./features/fir/fir-list.component').then(m => m.FirListComponent),
      },
      {
        // Dettaglio di un singolo formulario: dati, stato RENTRI, cronologia trasmissioni, azioni.
        path: 'fir/:id',
        canActivate: [moduloGuard],
        data: { modulo: 'fir' },
        loadComponent: () =>
          import('./features/fir/fir-detail.component').then(m => m.FirDetailComponent),
      },
      {
        path: 'cer',
        canActivate: [moduloGuard],
        data: { modulo: 'cer' },
        loadComponent: () =>
          import('./features/cer/cer-search.component').then(m => m.CerSearchComponent),
      },
      {
        path: 'produttori',
        canActivate: [moduloGuard],
        data: { modulo: 'anagrafiche' },
        loadComponent: () =>
          import('./features/registry/produttori-list.component').then(
            m => m.ProduttoriListComponent
          ),
      },
      {
        path: 'trasportatori',
        canActivate: [moduloGuard],
        data: { modulo: 'anagrafiche' },
        loadComponent: () =>
          import('./features/registry/trasportatori-list.component').then(
            m => m.TrasportatoriListComponent
          ),
      },
      {
        path: 'destinatari',
        canActivate: [moduloGuard],
        data: { modulo: 'anagrafiche' },
        loadComponent: () =>
          import('./features/registry/destinatari-list.component').then(
            m => m.DestinatariListComponent
          ),
      },
      {
        path: 'notifications',
        loadComponent: () =>
          import('./features/notifications/notifications-page/notifications-page.component').then(
            m => m.NotificationsPageComponent
          ),
      },
      {
        // Comunicazioni ai consorzi (O.R.SO., 4.9a): lettura per tutti, scrittura ADMIN/OPERATOR (backend)
        path: 'comunicazioni',
        canActivate: [moduloGuard],
        data: { modulo: 'comunicazioni' },
        loadComponent: () =>
          import('./features/comunicazioni/comunicazioni.component').then(
            m => m.ComunicazioniComponent
          ),
      },
      {
        // CONOU e COBAT (4.9c-d): stesso modulo commerciale di O.R.SO.
        path: 'comunicazioni/consorzi',
        canActivate: [moduloGuard],
        data: { modulo: 'comunicazioni' },
        loadComponent: () =>
          import('./features/comunicazioni/comunicazioni-tracciati.component').then(
            m => m.ComunicazioniTracciatiComponent
          ),
      },
      {
        // O.R.R. Campania (4.9f): un file per sede e attività; stesso modulo `comunicazioni`
        path: 'comunicazioni/orr',
        canActivate: [moduloGuard],
        data: { modulo: 'comunicazioni' },
        loadComponent: () =>
          import('./features/comunicazioni/orr.component').then(m => m.OrrComponent),
      },
      {
        path: 'mud',
        canActivate: [moduloGuard],
        data: { modulo: 'mud' },
        loadComponent: () => import('./features/mud/mud.component').then(m => m.MudComponent),
      },
      {
        path: 'esg',
        canActivate: [moduloGuard],
        data: { modulo: 'esg' },
        loadComponent: () => import('./features/esg/esg.component').then(m => m.EsgComponent),
      },
      {
        path: 'pese',
        canActivate: [moduloGuard],
        data: { modulo: 'pese' },
        loadComponent: () => import('./features/pese/pese.component').then(m => m.PeseComponent),
      },
      {
        path: 'giacenze',
        canActivate: [moduloGuard],
        data: { modulo: 'giacenze' },
        loadComponent: () =>
          import('./features/giacenze/giacenze.component').then(m => m.GiacenzeComponent),
      },
      {
        path: 'giacenze/abbinamenti',
        canActivate: [moduloGuard],
        data: { modulo: 'giacenze' },
        loadComponent: () =>
          import('./features/giacenze/abbinamenti.component').then(m => m.AbbinamentiComponent),
      },
      {
        // Registro cronologico di carico/scarico (art. 190 D.Lgs 152/2006)
        path: 'registro',
        canActivate: [moduloGuard],
        data: { modulo: 'registro' },
        loadComponent: () =>
          import('./features/registro/registro.component').then(m => m.RegistroComponent),
      },
      {
        // Archivio degli anni precedenti al taglio (import dal gestionale precedente): sola consultazione
        path: 'archivio-anni',
        canActivate: [moduloGuard],
        data: { modulo: 'registro' },
        loadComponent: () =>
          import('./features/archivio-anni/archivio-anni.component').then(
            m => m.ArchivioAnniComponent
          ),
      },
      {
        path: 'anomalie',
        canActivate: [moduloGuard],
        data: { modulo: 'anomalie' },
        loadComponent: () =>
          import('./features/anomaly/anomaly.component').then(m => m.AnomalyComponent),
      },
      {
        path: 'clienti',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/clienti/clienti-list.component').then(m => m.ClientiListComponent),
      },
      {
        path: 'clienti/tabelle',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/clienti/tabelle/tabelle-fatturazione.component').then(
            m => m.TabelleFatturazioneComponent
          ),
      },
      {
        path: 'clienti/agenti',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/clienti/agenti-list.component').then(m => m.AgentiListComponent),
      },
      {
        path: 'clienti/addebiti',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/listino/addebiti-list.component').then(m => m.AddebitiListComponent),
      },
      {
        path: 'legami/da-collegare',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/legami/da-collegare.component').then(m => m.DaCollegareComponent),
      },
      {
        path: 'fatturazione',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadChildren: () =>
          import('./features/fatturazione/fatturazione.routes').then(m => m.FATTURAZIONE_ROUTES),
      },
      {
        path: 'clienti/fatturazione',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/legami/impostazioni-fatturazione.component').then(
            m => m.ImpostazioniFatturazioneComponent
          ),
      },
      {
        // Emissione SDI (4.5a): backend @RichiedeModulo('sdi').
        path: 'sdi/configurazione',
        canActivate: [moduloGuard],
        data: { modulo: 'sdi' },
        loadComponent: () =>
          import('./features/sdi/configurazione-sdi.component').then(
            m => m.ConfigurazioneSdiComponent
          ),
      },
      {
        // Fatture passive (4.5p): archivio e consultazione.
        path: 'sdi/fatture-ricevute',
        canActivate: [moduloGuard],
        canDeactivate: [confermaUscitaGuard],
        data: { modulo: 'sdi' },
        loadComponent: () =>
          import('./features/sdi/fatture-ricevute/fatture-ricevute-lista.component').then(
            m => m.FattureRicevuteListaComponent
          ),
      },
      {
        path: 'sdi/fatture-ricevute/:id',
        canActivate: [moduloGuard],
        data: { modulo: 'sdi' },
        loadComponent: () =>
          import('./features/sdi/fatture-ricevute/fattura-ricevuta-dettaglio.component').then(
            m => m.FatturaRicevutaDettaglioComponent
          ),
      },
      {
        // actionUrl delle notifiche della conservazione: porta all'elenco dei pacchetti.
        path: 'conservazione',
        pathMatch: 'full',
        redirectTo: 'conservazione/pacchetti',
      },
      {
        // Versamento al conservatore (C10): backend @RichiedeModulo('conservazione').
        path: 'conservazione/configurazione',
        canActivate: [moduloGuard],
        data: { modulo: 'conservazione' },
        loadComponent: () =>
          import('./features/conservazione/configurazione-conservazione.component').then(
            m => m.ConfigurazioneConservazioneComponent
          ),
      },
      {
        path: 'conservazione/pacchetti',
        canActivate: [moduloGuard],
        data: { modulo: 'conservazione' },
        loadComponent: () =>
          import('./features/conservazione/pacchetti-conservazione.component').then(
            m => m.PacchettiConservazioneComponent
          ),
      },
      {
        path: 'conservazione/pacchetti/:id',
        canActivate: [moduloGuard],
        data: { modulo: 'conservazione' },
        loadComponent: () =>
          import('./features/conservazione/pacchetto-dettaglio.component').then(
            m => m.PacchettoDettaglioComponent
          ),
      },
      {
        // Ritiri programmati (4.7): backend @RichiedeModulo('ritiri').
        path: 'ritiri',
        canActivate: [moduloGuard],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/ritiri/ritiri.component').then(m => m.RitiriComponent),
      },
      {
        // Anagrafica degli autisti (app campo, P1): backend @RichiedeModulo('ritiri', 'campo').
        path: 'autisti',
        canActivate: [moduloGuard],
        data: { modulo: ['ritiri', 'campo'] },
        loadComponent: () =>
          import('./features/autisti/autisti.component').then(m => m.AutistiComponent),
      },
      {
        // «Esiti dal campo» (app campo, P4): backend @RichiedeModulo('campo').
        path: 'esiti-campo',
        canActivate: [moduloGuard],
        data: { modulo: 'campo' },
        loadComponent: () =>
          import('./features/esiti-campo/esiti-campo.component').then(m => m.EsitiCampoComponent),
      },
      {
        // «Ricevute di ritiro» (app campo, P6): archivio dei PDF firmati; backend @RichiedeModulo('campo').
        path: 'ricevute-campo',
        canActivate: [moduloGuard],
        data: { modulo: 'campo' },
        loadComponent: () =>
          import('./features/ricevute-campo/ricevute-campo.component').then(
            m => m.RicevuteCampoComponent
          ),
      },
      {
        // Lista del giorno da telefono (ordine di giro, PDF del FIR, non eseguito).
        path: 'ritiri/giorno',
        canActivate: [moduloGuard],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/ritiri/ritiri-giorno.component').then(m => m.RitiriGiornoComponent),
      },
      {
        // Pianificazione dei giri: Leaflet si scarica solo con le pagine che hanno la mappa.
        path: 'ritiri/giri',
        canActivate: [moduloGuard],
        canDeactivate: [(pagina: PianificazioneGiriComponent) => pagina.puoUscire()],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/giri/pianificazione-giri.component').then(
            m => m.PianificazioneGiriComponent
          ),
      },
      {
        path: 'ritiri/coordinate',
        canActivate: [moduloGuard],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/giri/coordinate-sedi.component').then(m => m.CoordinateSediComponent),
      },
      {
        path: 'ritiri/impostazioni-giri',
        canActivate: [moduloGuard],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/giri/impostazioni-giri.component').then(
            m => m.ImpostazioniGiriComponent
          ),
      },
      {
        // Portata e ADR dei mezzi anche senza il modulo pese: backend @RichiedeModulo('pese', 'ritiri').
        path: 'ritiri/mezzi',
        canActivate: [moduloGuard],
        data: { modulo: 'ritiri' },
        loadComponent: () =>
          import('./features/giri/mezzi-giri.component').then(m => m.MezziGiriComponent),
      },
      {
        // Modelli di stampa (FIR e distinta dei ritiri): backend @RichiedeModulo('fir', 'ritiri')
        // e solo ADMIN. Basta uno dei due moduli.
        path: 'impostazioni/modelli-stampa',
        canActivate: [moduloGuard],
        data: { modulo: ['fir', 'ritiri'] },
        loadComponent: () =>
          import('./features/impostazioni/modelli-stampa/modelli-stampa.component').then(
            m => m.ModelliStampaComponent
          ),
      },
      {
        path: 'contratti-clienti',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/contratti-cliente/contratti-cliente-list.component').then(
            m => m.ContrattiClienteListComponent
          ),
      },
      {
        path: 'contratti-clienti/:id/listino',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/listino/listino-contratto.component').then(
            m => m.ListinoContrattoComponent
          ),
      },
      {
        path: 'contratti',
        canActivate: [moduloGuard],
        data: { modulo: 'contratti' },
        loadComponent: () =>
          import('./features/contracts/contracts-list.component').then(
            m => m.ContractsListComponent
          ),
      },
      {
        // Dati di riferimento (tabelle condivise ISTAT/ATECO): manutenzione di
        // piattaforma, riservata al SUPER_ADMIN (2026-07-28). Il guard evita
        // l'accesso digitando l'URL; l'autorizzazione reale resta sul backend
        // (reference-data.controller.ts, @Roles('SUPER_ADMIN')).
        path: 'reference-data',
        canActivate: [superAdminGuard, moduloGuard],
        data: { modulo: 'reference_data' },
        loadComponent: () =>
          import('./features/reference-data/reference-data.component').then(
            m => m.ReferenceDataComponent
          ),
      },
      {
        // Gestione abbonamento SaaS (pagamento, upgrade piano, Billing Portal Stripe).
        // Riservata al SUPER_ADMIN per decisione del committente (2026-07-26):
        // nemmeno gli ADMIN dei tenant devono potervi accedere. Il guard evita
        // l'accesso via URL; l'autorizzazione reale resta sul backend
        // (billing.controller.ts, @Roles('SUPER_ADMIN')).
        path: 'abbonamento',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./features/billing/billing-page.component').then(m => m.BillingPageComponent),
      },
      {
        // Amministrazione piattaforma — gestione tenant (SUPER_ADMIN; enforcement lato backend)
        path: 'admin/tenants',
        loadComponent: () =>
          import('./features/admin/tenants/tenant-admin.component').then(
            m => m.TenantAdminComponent
          ),
      },
      {
        // Amministrazione — gestione utenti (SUPER_ADMIN / ADMIN; enforcement lato backend)
        path: 'admin/utenti',
        loadComponent: () =>
          import('./features/admin/users/user-admin.component').then(m => m.UserAdminComponent),
      },
      {
        // Stato del sistema — pagina di piattaforma (SUPER_ADMIN: espone
        // aggregati di TUTTE le aziende; enforcement lato backend, guard qui
        // per non mostrare una pagina che risponderebbe 403)
        path: 'admin/stato-sistema',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./features/admin/system-health/system-health.component').then(
            m => m.SystemHealthComponent
          ),
      },
      {
        // Riconciliazione dell'import dal gestionale precedente (I8): governa l'import di tutte le aziende, quindi
        // solo SUPER_ADMIN; l'enforcement reale e' sul backend (riconciliazione-import.controller.ts).
        path: 'admin/riconciliazione-import',
        canActivate: [superAdminGuard],
        loadComponent: () =>
          import('./features/admin/import/riconciliazione-import.component').then(
            m => m.RiconciliazioneImportComponent
          ),
      },
      {
        // Gestione certificato RENTRI (solo admin — enforcement lato componente + backend)
        path: 'rentri/certificato',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-credential.component').then(
            m => m.RentriCredentialComponent
          ),
      },
      {
        // Credenziali CA-RENTRI per persona (app campo, C1): backend solo ADMIN/SUPER_ADMIN.
        path: 'rentri/credenziali-persona',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/credenziali-persona.component').then(
            m => m.CredenzialiPersonaComponent
          ),
      },
      {
        // Modalità di legame RENTRI (solo admin — enforcement lato componente + backend)
        path: 'rentri/modalita-legame',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-modalita-legame.component').then(
            m => m.RentriModalitaLegameComponent
          ),
      },
      {
        // Sedi RENTRI / unità locali del tenant, R2 multi-sede (solo admin — enforcement lato componente + backend)
        path: 'rentri/sedi',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-unita-locale.component').then(
            m => m.RentriUnitaLocaleComponent
          ),
      },
      {
        // Ricerca e aggancio formulari RENTRI (R2 Task 8) — SUPER_ADMIN/ADMIN/OPERATOR,
        // enforcement lato componente + backend (RentriFormulariController)
        path: 'rentri/formulari',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-formulari.component').then(
            m => m.RentriFormulariComponent
          ),
      },
      {
        // Unità locali lette dall'ente RENTRI, R4 Task 7 (solo admin — enforcement lato componente + backend)
        path: 'rentri/unita-locali',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-siti.component').then(m => m.RentriSitiComponent),
      },
      {
        // Diagnostica allineamento codifiche RENTRI, R4 Task 7 (solo admin — enforcement lato componente + backend)
        path: 'rentri/codifiche',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-codifiche-diagnostica.component').then(
            m => m.RentriCodificheDiagnosticaComponent
          ),
      },
      {
        // Diagnostica RENTRI — salute del collegamento da dati locali, R5 Task 3
        // (SUPER_ADMIN/ADMIN/OPERATOR — enforcement lato componente + backend)
        path: 'rentri/diagnostica',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-diagnostica.component').then(
            m => m.RentriDiagnosticaComponent
          ),
      },
      {
        // Blocchi virtuali e scorta di numeri vidimati (SUPER_ADMIN/ADMIN/OPERATOR
        // in lettura, scrittura solo admin — enforcement lato componente + backend)
        path: 'rentri/blocchi',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-blocchi.component').then(m => m.RentriBlocchiComponent),
      },
      {
        // Continuita' RENTRI (pila 8, K9): stato dell'ente, periodi, riallineamento. Accetta ?fir=<id> e #riallineamento.
        // Lettura per tutti i ruoli d'ufficio; le azioni sono gated nel componente e nel backend.
        path: 'rentri/continuita',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/continuita/continuita.component').then(
            m => m.ContinuitaComponent
          ),
      },
      {
        // Trasmissione dei dati dei FIR con rifiuti pericolosi (FIR in viaggio, P12): lettura anche VIEWER,
        // scrittura solo SUPER_ADMIN/ADMIN/OPERATOR (gate nel componente e nel backend).
        path: 'rentri/trasmissioni',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-trasmissioni.component').then(
            m => m.RentriTrasmissioniComponent
          ),
      },
      {
        // Copie cartacee dei FIR (FIR in viaggio, P11): carica del trasportatore, conferma o respingimento
        // degli altri soggetti (SUPER_ADMIN/ADMIN/OPERATOR — enforcement lato componente + backend)
        path: 'rentri/copie-cartacee',
        canActivate: [moduloGuard],
        data: { modulo: 'rentri' },
        loadComponent: () =>
          import('./features/rentri/rentri-copie-cartacee.component').then(
            m => m.RentriCopieCartaceeComponent
          ),
      },
      // T179: Custom Role Management Routes
      {
        path: 'permissions',
        children: [
          {
            path: 'roles',
            loadComponent: () =>
              import('./features/permissions/pages/role-management/role-management.component').then(
                m => m.RoleManagementComponent
              ),
          },
          {
            path: 'roles/create',
            loadComponent: () =>
              import(
                './features/permissions/pages/custom-role-builder/custom-role-builder.component'
              ).then(m => m.CustomRoleBuilderComponent),
          },
          {
            path: 'roles/edit/:id',
            loadComponent: () =>
              import(
                './features/permissions/pages/custom-role-builder/custom-role-builder.component'
              ).then(m => m.CustomRoleBuilderComponent),
          },
          {
            path: 'my-permissions',
            loadComponent: () =>
              import(
                './features/permissions/pages/permission-discovery/permission-discovery.component'
              ).then(m => m.PermissionDiscoveryComponent),
          },
          {
            path: 'audit',
            loadComponent: () =>
              import(
                './features/permissions/pages/audit-trail-viewer/audit-trail-viewer.component'
              ).then(m => m.AuditTrailViewerComponent),
          },
          {
            path: 'consultant-dashboard',
            loadComponent: () =>
              import(
                './features/permissions/pages/consultant-dashboard/consultant-dashboard.component'
              ).then(m => m.ConsultantDashboardComponent),
          },
          {
            path: 'my-grants',
            loadComponent: () =>
              import('./features/permissions/pages/my-grants/my-grants.component').then(
                m => m.MyGrantsComponent
              ),
          },
          {
            path: 'pending-grants',
            loadComponent: () =>
              import('./features/permissions/pages/pending-grants/pending-grants.component').then(
                m => m.PendingGrantsComponent
              ),
          },
          {
            path: 'my-assignments',
            loadComponent: () =>
              import('./features/permissions/pages/my-assignments/my-assignments.component').then(
                m => m.MyAssignmentsComponent
              ),
          },
          {
            path: 'denied',
            loadComponent: () =>
              import(
                './features/permissions/pages/permission-denied/permission-denied.component'
              ).then(m => m.PermissionDeniedComponent),
          },
        ],
      },
    ],
  },
  {
    path: '**',
    redirectTo: 'dashboard',
  },
]
