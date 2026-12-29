/**
 * Ricollega al loro FIR le copie cartacee registrate con `fir_id` nullo (pila 20). Il numero di un FIR di continuita'
 * sta in `rentri_numeri_vidimati` e non in `firs.rentri_numero_fir`: fino al 23/12 il caricamento a mano cercava solo
 * li' e la copia restava scollegata.
 *
 * Regola (la stessa del caricamento, `trovaFirPerNumeroEnte`): il FIR con quel numero dell'ente, altrimenti l'unico
 * FIR che ha consumato quel numero vidimato, se non si e' poi agganciato a un altro formulario. Zero o piu' FIR = non
 * si tocca. Si scrive una sola colonna (`fir_id`) e solo se e' ancora nulla: rilanciare e' sicuro. L'ente non si chiama.
 *
 * Di DEFAULT non scrive nulla. Ruolo `wasteflow_sistema` (vede tutte le aziende): la RLS non protegge le scritture,
 * restano i filtri espliciti su `tenant_id`. Il rapporto contiene solo id ed esiti, mai numeri FIR o denominazioni.
 */
import type { PrismaClient } from '@prisma/client'

export type EsitoRicollegamento =
  | 'DA_RICOLLEGARE' // verifica: lo farebbe
  | 'RICOLLEGATA'
  | 'NESSUN_FIR' // formulario che non e' in WasteFlow: caso previsto
  | 'PIU_FIR' // ambiguo: lo guarda una persona
  | 'GIA_CORRETTA' // nel frattempo qualcuno l'ha collegata
  | 'ERRORE'

export interface RigaRicollegamento {
  copiaId: string
  tenantId: string
  verso: string
  firId: string | null
  esito: EsitoRicollegamento
  /** Solo per `ERRORE`: il codice, mai il messaggio. */
  errore?: string
}

export interface RapportoRicollegamento {
  applicato: boolean
  copieTotali: number
  scollegate: number
  errori: number
  riepilogo: Record<string, number>
  righe: RigaRicollegamento[]
}

type Db = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>

interface Candidata {
  copiaId: string
  tenantId: string
  verso: string
  firId: string | null
  candidati: number
}

/** Le copie scollegate con il FIR a cui appartengono, se e' uno solo. Sola lettura. */
export async function censisciCopieScollegate(db: Db): Promise<Candidata[]> {
  const righe = await db.$queryRaw<Array<Omit<Candidata, 'candidati'> & { candidati: bigint }>>`
    WITH "scollegate" AS (
      SELECT c."id", c."tenant_id", c."verso",
             upper(regexp_replace(c."numero_fir", '[[:space:]/_-]', '', 'g')) AS "numero"
        FROM "fir_copie_cartacee_rentri" c
       WHERE c."fir_id" IS NULL
         -- Prenotazione liberata (l'ente ha rifiutato): non e' una copia.
         AND NOT (c."identificativo_ente" LIKE 'incerta:%' AND c."caricata_il" IS NULL)
    ), "diretti" AS (
      SELECT s."id", f."id" AS "fir_id"
        FROM "scollegate" s
        JOIN "firs" f ON f."tenant_id" = s."tenant_id"
         AND upper(regexp_replace(f."rentri_numero_fir", '[[:space:]/_-]', '', 'g')) = s."numero"
    ), "vidimati" AS (
      SELECT s."id", v."fir_id", f."rentri_numero_fir", s."numero"
        FROM "scollegate" s
        JOIN "rentri_numeri_vidimati" v ON v."tenant_id" = s."tenant_id"
         AND v."stato"::text = 'USATO' AND v."fir_id" IS NOT NULL
         AND upper(regexp_replace(v."numero_fir", '[[:space:]/_-]', '', 'g')) = s."numero"
        JOIN "firs" f ON f."id" = v."fir_id" AND f."tenant_id" = v."tenant_id"
       WHERE NOT EXISTS (SELECT 1 FROM "diretti" d WHERE d."id" = s."id")
    ), "candidati" AS (
      SELECT "id", "fir_id" FROM "diretti"
      UNION
      -- Numero consumato ma non usato: il FIR si e' agganciato a un altro formulario, la copia non e' la sua.
      SELECT "id", "fir_id" FROM "vidimati"
       WHERE "rentri_numero_fir" IS NULL OR "rentri_numero_fir" = ''
    )
    SELECT s."id"::text AS "copiaId", s."tenant_id"::text AS "tenantId", s."verso",
           count(k."fir_id")::bigint AS "candidati",
           CASE WHEN count(k."fir_id") = 1 THEN min(k."fir_id"::text) END AS "firId"
      FROM "scollegate" s
      LEFT JOIN "candidati" k ON k."id" = s."id"
     GROUP BY s."id", s."tenant_id", s."verso"
     ORDER BY s."tenant_id", s."id"`
  return righe.map(r => ({ ...r, candidati: Number(r.candidati) }))
}

/** Codice sicuro di un errore: mai il messaggio, che potrebbe contenere dati. */
function codiceErrore(e: unknown): string {
  const x = e as { code?: string; name?: string } | null
  return x?.code ?? x?.name ?? 'ERRORE'
}

export async function ricollegaCopieCartacee(d: {
  db: Db
  applica: boolean
  /** Riceve l'elenco dei candidati prima della prima scrittura: se fallisce, non si scrive nulla. */
  primaDiScrivere?: (candidati: RapportoRicollegamento) => void | Promise<void>
}): Promise<RapportoRicollegamento> {
  // Controllo di plausibilita': con un ruolo soggetto alla RLS si vedrebbero 0 FIR e «tutto a posto».
  const [visti] = await d.db.$queryRaw<Array<{ firs: bigint; copie: bigint }>>`
    SELECT (SELECT count(*) FROM "firs") AS "firs",
           (SELECT count(*) FROM "fir_copie_cartacee_rentri") AS "copie"`
  if (Number(visti.firs) === 0) {
    throw new Error(
      "Controllo di plausibilita' fallito: il ruolo non vede nessun FIR (RLS?). Usa wasteflow_sistema."
    )
  }

  const rapporto = (righe: RigaRicollegamento[], applicato: boolean): RapportoRicollegamento => {
    const riepilogo: Record<string, number> = {}
    for (const r of righe) riepilogo[r.esito] = (riepilogo[r.esito] ?? 0) + 1
    return {
      applicato,
      copieTotali: Number(visti.copie),
      scollegate: righe.length,
      errori: riepilogo.ERRORE ?? 0,
      riepilogo,
      righe,
    }
  }

  const candidati = (await censisciCopieScollegate(d.db)).map(
    (c): RigaRicollegamento => ({
      copiaId: c.copiaId,
      tenantId: c.tenantId,
      verso: c.verso,
      firId: c.firId,
      esito: c.firId ? 'DA_RICOLLEGARE' : c.candidati === 0 ? 'NESSUN_FIR' : 'PIU_FIR',
    })
  )
  if (!d.applica) return rapporto(candidati, false)

  await d.primaDiScrivere?.(rapporto(candidati, false))
  const righe: RigaRicollegamento[] = []
  for (const c of candidati) {
    if (c.esito !== 'DA_RICOLLEGARE') {
      righe.push(c)
      continue
    }
    try {
      const n = await d.db.$executeRaw`
        UPDATE "fir_copie_cartacee_rentri"
           SET "fir_id" = ${c.firId}::uuid, "aggiornata_il" = now()
         WHERE "id" = ${c.copiaId}::uuid AND "tenant_id" = ${c.tenantId}::uuid AND "fir_id" IS NULL`
      righe.push({ ...c, esito: n === 1 ? 'RICOLLEGATA' : 'GIA_CORRETTA' })
    } catch (errore) {
      righe.push({ ...c, esito: 'ERRORE', errore: codiceErrore(errore) })
    }
  }
  return rapporto(righe, true)
}

/**
 * Argomenti della CLI. Senza nulla vale `--verifica`. `--applica` vuole `--rapporto`: gli id delle copie toccate sono
 * l'unico modo di tornare indietro.
 */
export function leggiArgomenti(argv: string[]): { applica: boolean; rapporto: string | null } {
  let verifica = false
  let applica = false
  let rapporto: string | null = null
  for (const a of argv) {
    if (a === '--verifica') verifica = true
    else if (a === '--applica') applica = true
    else if (a.startsWith('--rapporto=') && a.length > '--rapporto='.length) {
      rapporto = a.slice('--rapporto='.length)
    } else throw new Error(`Argomento non riconosciuto: ${a}`)
  }
  if (verifica && applica) throw new Error('--verifica e --applica si escludono a vicenda')
  if (applica && !rapporto) {
    throw new Error('--applica richiede --rapporto=<file.json> (serve per tornare indietro)')
  }
  return { applica, rapporto }
}
