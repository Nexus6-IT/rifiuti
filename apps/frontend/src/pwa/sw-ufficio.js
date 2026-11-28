// Service worker del frontend d'ufficio (P8): SOLO notifiche push. Nessuna cache e nessun
// intercettamento delle richieste: l'app resta quella servita dal server (niente versioni
// vecchie dopo un deploy, nessun dato dell'azienda in una cache del browser).
//
// Il push arriva SENZA dati (nessun dato dell'azienda sul servizio push del browser): qui si
// mostra un testo generico (il motivo non e' leggibile dal worker, quindi uno solo per tutti
// i motivi): l'amministratore apre l'app e vede cruscotto ed esiti dal campo.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  event.waitUntil(
    self.registration.showNotification('WasteFlow', {
      body: 'C’è qualcosa che richiede la tua attenzione. Apri l’app per vedere.',
      icon: '/icone/192.png',
      badge: '/icone/192.png',
      // Lo stesso tag: un nuovo avviso sostituisce quello non ancora letto.
      tag: 'ufficio',
    })
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const destinazione = new URL('/dashboard', self.location.origin).href
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(finestre => {
      const aperta = finestre.find(
        f => f.url.startsWith(self.location.origin + '/') && !f.url.includes('/campo/')
      )
      return aperta ? aperta.focus() : self.clients.openWindow(destinazione)
    })
  )
})
