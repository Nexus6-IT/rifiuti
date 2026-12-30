// Indirizzi del webhook di prima di un cambio di provider o ambiente. Le notifiche delle fatture gia'
// emesse continuano ad arrivare li', firmate col segreto di allora, e il polling non le copre (chiede
// solo per l'ambiente di ora): il vecchio token vale ancora, ma solo per loro. Si cancella, segreto
// compreso, quando non manca piu' nulla e comunque dopo 12 mesi; rigenerare il token a mano cancella tutto subito.
import { Prisma } from '@prisma/client'

/** Margine per le notifiche in ritardo, dopo la conclusione dell'ultimo invio. */
export const MARGINE_TOKEN_PRECEDENTE_MS = 30 * 86_400_000

/** Lo stato puo' ancora cambiare con una notifica. */
const STATI_APERTI = ['DA_INVIARE', 'IN_INVIO', 'INCERTA', 'INVIATA']
/** Per la PA la consegna (o la mancata consegna) non e' la fine: mancano esito, decorrenza o attestazione. */
const STATI_APERTI_PA = ['CONSEGNATA', 'NON_CONSEGNATA']

const APERTO = Prisma.sql`(t.stato::text = ANY(${STATI_APERTI}::text[])
  OR (t.stato::text = ANY(${STATI_APERTI_PA}::text[]) AND d.formato_trasmissione = 'FPA12'))`

/**
 * Invii del provider e dell'ambiente della riga `p` che rispettano `condizione`. Solo quelli creati
 * entro `fino`: chi torna all'ambiente di prima invia con l'indirizzo nuovo.
 */
function esisteInvio(fino: Prisma.Sql, condizione: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "trasmissioni_sdi" t
    JOIN "documenti_fattura" d ON d.id = t.documento_id AND d.tenant_id = t.tenant_id
    WHERE t.tenant_id = p.tenant_id AND t.provider = p.provider AND t.ambiente = p.ambiente
      AND t.created_at <= ${fino} AND ${condizione})`
}

/** Non conclusi, o conclusi da meno del margine. */
function inviiDaAttendere(fino: Prisma.Sql, ora: Date): Prisma.Sql {
  const limite = new Date(ora.getTime() - MARGINE_TOKEN_PRECEDENTE_MS)
  return esisteInvio(fino, Prisma.sql`(${APERTO} OR t.updated_at >= ${limite}::timestamptz)`)
}

/**
 * Copia token e segreto (gia' cifrato, senza passare dal codice) della configurazione PRIMA che cambi.
 * Senza segreto, o senza invii da attendere, non conserva nulla. Restituisce quante righe (0 o 1).
 */
export function conservaTokenAttuale(
  tx: Prisma.TransactionClient,
  tenantId: string,
  ora: Date
): Promise<number> {
  return tx.$executeRaw`
    INSERT INTO "token_webhook_sdi_precedenti"
      (tenant_id, provider, ambiente, token_sha256, segreto_cifrato)
    SELECT p.tenant_id, p.provider, p.ambiente, p.webhook_token_sha256, p.webhook_segreto_cifrato
    FROM "configurazioni_sdi" p
    WHERE p.tenant_id = ${tenantId}::uuid AND p.webhook_segreto_cifrato IS NOT NULL
      AND ${inviiDaAttendere(Prisma.sql`now()`, ora)}`
}

export interface TokenCancellati {
  cancellati: number
  /** Almeno uno e' arrivato ai 12 mesi con invii di PRODUZIONE ancora aperti. */
  conInviiVeriAperti: boolean
}

/** Cancella i token che non servono piu', e quelli sostituiti da oltre 12 mesi anche se servirebbero. */
export async function cancellaTokenScaduti(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  tenantId: string,
  ora: Date
): Promise<TokenCancellati> {
  const sostituito = Prisma.sql`p.created_at`
  // `await` qui: la query di Prisma parte solo quando si attende, e deve partire nel contesto dell'azienda.
  const righe = await db.$queryRaw<{ veriAperti: boolean }[]>`
    DELETE FROM "token_webhook_sdi_precedenti" p
    WHERE p.tenant_id = ${tenantId}::uuid
      AND (p.created_at < ${ora}::timestamptz - interval '12 months'
        OR NOT ${inviiDaAttendere(sostituito, ora)})
    RETURNING (p.ambiente = 'PRODUZIONE' AND ${esisteInvio(sostituito, APERTO)}) AS "veriAperti"`
  return { cancellati: righe.length, conInviiVeriAperti: righe.some(r => r.veriAperti) }
}
