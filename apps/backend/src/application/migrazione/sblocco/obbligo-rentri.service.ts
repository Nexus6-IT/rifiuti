/**
 * Inizio dell'obbligo di trasmissione del registro a RENTRI, per azienda (I9, M1). Lo decide il SUPER_ADMIN
 * (scaglione del D.M. 59/2023 o data d'iscrizione effettiva) e lo sblocco dell'invio dell'import lo
 * legge dall'azienda: nessun default nel codice. Senza data lo sblocco rifiuta.
 */
import { Injectable } from '@nestjs/common'
import { assertNonPiattaforma } from '../../../core/context/azienda-piattaforma'
import { TenantContext } from '../../../core/context/tenant-context'
import { LoggerService } from '../../../core/logger/logger.service'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { LottoNonTrovatoError, SbloccoNonConsentitoError } from './errori-sblocco'

const FORMATO_GIORNO = /^\d{4}-\d{2}-\d{2}$/
const MINIMO = '2024-01-01'
const MASSIMO = '2035-12-31'

export class DataObbligoNonValidaError extends Error {
  constructor() {
    super(
      `la data d inizio dell obbligo deve essere un giorno YYYY-MM-DD fra ${MINIMO} e ${MASSIMO}`
    )
    this.name = 'DataObbligoNonValidaError'
  }
}

const comeGiorno = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null)

@Injectable()
export class ObbligoRentriService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ObbligoRentriService')
  }

  async leggi(tenantId: string): Promise<string | null> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { obbligoRegistroRentriDal: true },
    })
    if (!t) throw new LottoNonTrovatoError()
    return comeGiorno(t.obbligoRegistroRentriDal)
  }

  /** `giorno = null` toglie la data (lo sblocco tornera' a rifiutare). */
  async imposta(
    tenantId: string,
    giorno: string | null,
    utenteId: string,
    ruolo: string
  ): Promise<string | null> {
    if (ruolo !== 'SUPER_ADMIN') throw new SbloccoNonConsentitoError()
    if (
      giorno !== null &&
      (!FORMATO_GIORNO.test(giorno) ||
        Number.isNaN(Date.parse(`${giorno}T00:00:00Z`)) ||
        giorno < MINIMO ||
        giorno > MASSIMO)
    )
      throw new DataObbligoNonValidaError()
    assertNonPiattaforma(tenantId)
    // Audit nella stessa transazione, nel contesto dell'azienda interessata (RLS di `activity_logs`):
    // la data decide che cosa va a RENTRI, e un invio non si ritira.
    const dopo = await TenantContext.run(
      { tenantId, userId: utenteId },
      async () =>
        await this.prisma.$transaction(async tx => {
          const prima = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { obbligoRegistroRentriDal: true },
          })
          if (!prima) throw new LottoNonTrovatoError()
          const t = await tx.tenant.update({
            where: { id: tenantId },
            data: { obbligoRegistroRentriDal: giorno ? new Date(`${giorno}T00:00:00Z`) : null },
            select: { obbligoRegistroRentriDal: true },
          })
          const valori = {
            prima: comeGiorno(prima.obbligoRegistroRentriDal),
            dopo: comeGiorno(t.obbligoRegistroRentriDal),
          }
          await tx.activityLog.create({
            data: {
              tenantId,
              userId: utenteId,
              action: 'RENTRI_OBBLIGO_REGISTRO_IMPOSTATO',
              description:
                valori.dopo === null
                  ? "Inizio dell'obbligo di trasmissione del registro a RENTRI tolto"
                  : "Inizio dell'obbligo di trasmissione del registro a RENTRI impostato",
              metadata: valori,
            },
          })
          return valori.dopo
        })
    )
    this.logger.info('Inizio dell obbligo RENTRI impostato', {
      tenantId,
      utenteId,
      impostata: dopo !== null,
    })
    return dopo
  }
}
