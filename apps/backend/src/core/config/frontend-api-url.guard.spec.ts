import * as fs from 'fs'
import * as path from 'path'

// Guardiano del contesto azienda: il frontend aggiunge `X-Tenant-ID` solo alle richieste
// dirette al backend (tenant.interceptor.ts). Un percorso `/api/v1/...` scritto a mano nei
// sorgenti funzionerebbe in produzione (apiUrl relativo) ma in sviluppo (apiUrl assoluto)
// uscirebbe senza header o verso un'altra origine: ogni chiamata parte da `environment.apiUrl`.

const SRC_FRONTEND = path.resolve(__dirname, '../../../../frontend/src')

/** Letterali ammessi: file (relativo a `src/`) -> motivo. */
const ECCEZIONI: Record<string, string> = {
  'app/core/interceptors/tenant.interceptor.ts':
    "riconosce come backend anche il percorso relativo /api/v1 (difesa dell'header)",
  'app/features/auth/components/spid-reauth-modal/spid-reauth-modal.component.ts':
    'navigazione di pagina (window.location), non una richiesta HTTP: nessun header possibile',
  'environments/environment.prod.ts': "definizione dell'apiUrl relativo di produzione",
}

function sorgentiTs(cartella: string): string[] {
  return fs.readdirSync(cartella, { withFileTypes: true }).flatMap(voce => {
    const percorso = path.join(cartella, voce.name)
    if (voce.isDirectory()) return sorgentiTs(percorso)
    return voce.name.endsWith('.ts') && !voce.name.endsWith('.spec.ts') ? [percorso] : []
  })
}

/** Righe di codice (non commento) che contengono un letterale con `/api/v1`. */
function righeConLetterale(testo: string): number[] {
  return testo
    .split('\n')
    .map((riga, i) => ({ riga: riga.trim(), n: i + 1 }))
    .filter(({ riga }) => !/^(\/\/|\/?\*)/.test(riga) && /['"`]\/api\/v1/.test(riga))
    .map(({ n }) => n)
}

describe('frontend: nessun percorso /api/v1 scritto a mano', () => {
  it('le chiamate al backend partono da environment.apiUrl', () => {
    const violazioni: string[] = []
    for (const file of sorgentiTs(SRC_FRONTEND)) {
      const relativo = path.relative(SRC_FRONTEND, file).split(path.sep).join('/')
      if (relativo in ECCEZIONI) continue
      const righe = righeConLetterale(fs.readFileSync(file, 'utf8'))
      if (righe.length) violazioni.push(`${relativo}:${righe.join(',')}`)
    }
    expect(violazioni).toEqual([])
  })

  it('le eccezioni dichiarate esistono ancora', () => {
    for (const relativo of Object.keys(ECCEZIONI)) {
      expect(fs.existsSync(path.join(SRC_FRONTEND, relativo))).toBe(true)
    }
  })
})
