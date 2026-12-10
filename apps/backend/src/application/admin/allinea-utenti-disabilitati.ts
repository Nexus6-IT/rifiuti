/**
 * Allineamento di `users.disabilitato_il` a Keycloak (H5). Prima del rilascio la colonna e' NULL per tutti,
 * anche per chi e' gia' disabilitato su Keycloak: questa funzione trova quegli utenti e, solo con `applica`,
 * valorizza la colonna. NON tocca Keycloak, NON revoca credenziali: solo la colonna. Idempotente (aggiorna solo
 * righe ancora NULL). Il rapporto contiene solo conteggi e id: mai email, nomi, codici fiscali.
 *
 * La CLI (`cli/allinea-utenti-disabilitati.ts`) la lancia col ruolo di sistema; la logica sta qui per la CI.
 */
export interface UtenteDaVerificare {
  id: string
  keycloakId: string
}

export interface PortaUtentiDb {
  /** Utenti con `disabilitato_il` NULL (tutte le aziende), in ordine stabile, a blocchi dopo `dopoId`. */
  utentiAbilitati(dopoId: string | null, quanti: number): Promise<UtenteDaVerificare[]>
  /** Valorizza `disabilitato_il` SOLO se ancora NULL. Ritorna le righe toccate (0 o 1). */
  segnaDisabilitato(id: string, quando: Date): Promise<number>
}

export interface PortaKeycloak {
  /** `true`/`false`, `null` se l'utente non esiste su Keycloak. */
  isUserEnabled(keycloakId: string): Promise<boolean | null>
}

export interface RapportoAllineamento {
  esaminati: number
  abilitatiSuKeycloak: number
  /** Disabilitati su Keycloak ma NULL nel DB: quelli che l'allineamento sistema. */
  daAllineare: number
  /** Presenti nel DB ma assenti su Keycloak: non si toccano, vanno guardati a mano. */
  assentiSuKeycloak: number
  /** Righe effettivamente aggiornate (solo con `applica`). */
  aggiornati: number
  errori: number
  /** Id (DB) degli utenti da allineare: nessun altro dato. */
  idDaAllineare: string[]
  idAssenti: string[]
}

const BLOCCO = 200

export async function allineaUtentiDisabilitati(opzioni: {
  db: PortaUtentiDb
  keycloak: PortaKeycloak
  applica: boolean
  adesso?: Date
}): Promise<RapportoAllineamento> {
  const r: RapportoAllineamento = {
    esaminati: 0,
    abilitatiSuKeycloak: 0,
    daAllineare: 0,
    assentiSuKeycloak: 0,
    aggiornati: 0,
    errori: 0,
    idDaAllineare: [],
    idAssenti: [],
  }
  const adesso = opzioni.adesso ?? new Date()
  let dopoId: string | null = null
  for (;;) {
    const blocco = await opzioni.db.utentiAbilitati(dopoId, BLOCCO)
    if (blocco.length === 0) break
    for (const u of blocco) {
      r.esaminati++
      try {
        const stato = await opzioni.keycloak.isUserEnabled(u.keycloakId)
        if (stato === null) {
          r.assentiSuKeycloak++
          r.idAssenti.push(u.id)
        } else if (stato) {
          r.abilitatiSuKeycloak++
        } else {
          r.daAllineare++
          r.idDaAllineare.push(u.id)
          if (opzioni.applica) r.aggiornati += await opzioni.db.segnaDisabilitato(u.id, adesso)
        }
      } catch {
        // Nessun dettaglio: il messaggio dell'errore puo' contenere dati dell'utente.
        r.errori++
      }
    }
    dopoId = blocco[blocco.length - 1].id
  }
  return r
}

/**
 * Argomenti della CLI. `--verifica` e `--applica` insieme sono un errore (con il vecchio «vince l'ultimo» una
 * verifica scriveva); senza nessuno dei due vale `--verifica`.
 */
export function leggiArgomenti(argv: string[]): { applica: boolean; rapporto?: string } {
  let verifica = false
  let applica = false
  let rapporto: string | undefined
  for (const a of argv) {
    if (a === '--verifica') verifica = true
    else if (a === '--applica') applica = true
    else if (a.startsWith('--rapporto=')) rapporto = a.slice('--rapporto='.length)
    else throw new Error(`Argomento non riconosciuto: ${a}`)
  }
  if (verifica && applica) throw new Error('--verifica e --applica si escludono a vicenda')
  return { applica, rapporto }
}
