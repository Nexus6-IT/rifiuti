import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantContext } from '../../../../core/context/tenant-context'
import { DomainException } from '../../../../domain/shared/domain-exception'
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service'
import { normalizzaNumeroFir } from '../../copia-cartacea-condizioni'
import {
  PREFISSO_ESITO_INCERTO,
  eEsitoIncerto,
  type MimeCopiaCartacea,
} from '../../copie-cartacee-rentri.port'
import { identificativiTenant, soggettoCoincide } from '../../soggetto-tenant-rentri'
import {
  CODICE_COPIA_DA_CONFERMARE,
  DURATA_CLAIM_MS,
  STATI_APERTI,
  STATI_IN_ATTESA,
  type CopiaDifferitaConFile,
  type CopiaDifferitaMeta,
  type DatiCopiaDifferita,
  type EsitoChiusuraScansione,
  type FirPerSalvataggio,
  type NuovaCopiaDifferita,
  type StatoCopiaDifferita,
} from './copia-differita'

/** Colonne lette quando il file NON serve: `file` resta fuori dalla select (5 MB per riga). */
const SELECT_META = {
  id: true,
  firId: true,
  periodoId: true,
  numeroFir: true,
  nomeFile: true,
  mime: true,
  dimensioneByte: true,
  stato: true,
  copiaId: true,
  erroreCodice: true,
  salvataIl: true,
  caricataIl: true,
  aggiornataIl: true,
} satisfies Prisma.RentriCopiaCartaceaDifferitaSelect

type RigaMeta = Prisma.RentriCopiaCartaceaDifferitaGetPayload<{ select: typeof SELECT_META }>

/** Prima di questo istante un `IN_CORSO` e' abbandonato: il processo che caricava e' caduto. */
const inizioClaimValido = (): Date => new Date(Date.now() - DURATA_CLAIM_MS)

/** Le scansioni che si possono prendere in carico o eliminare: in attesa, o con un caricamento abbandonato. */
function disponibili(): { OR: Prisma.RentriCopiaCartaceaDifferitaWhereInput[] } {
  return {
    OR: [
      { stato: { in: [...STATI_IN_ATTESA] } },
      { stato: 'IN_CORSO', aggiornataIl: { lt: inizioClaimValido() } },
    ],
  }
}

/** Lo stato come lo vede chi legge: un `IN_CORSO` abbandonato e' un tentativo non riuscito, non un caricamento in atto. */
function statoEffettivo(r: Pick<RigaMeta, 'stato' | 'aggiornataIl'>): StatoCopiaDifferita {
  return r.stato === 'IN_CORSO' && r.aggiornataIl < inizioClaimValido()
    ? 'IN_ERRORE'
    : (r.stato as StatoCopiaDifferita)
}

function comeMeta(r: RigaMeta): CopiaDifferitaMeta {
  return {
    id: r.id,
    firId: r.firId,
    periodoId: r.periodoId,
    numeroFir: r.numeroFir,
    nomeFile: r.nomeFile,
    mime: r.mime as MimeCopiaCartacea,
    dimensioneByte: r.dimensioneByte,
    stato: statoEffettivo(r),
    copiaId: r.copiaId,
    erroreCodice: r.erroreCodice,
    salvataIl: r.salvataIl,
    caricataIl: r.caricataIl,
  }
}

function eViolazioneUnico(errore: unknown): boolean {
  if (errore instanceof Prisma.PrismaClientKnownRequestError) return errore.code === 'P2002'
  return (errore as { code?: unknown } | null)?.code === '23505'
}

/**
 * Scansioni del FIR cartaceo salvate in continuita' (`rentri_copie_cartacee_differite`, pila 14 P3a). Ogni metodo gira
 * nel `TenantContext` dell'azienda indicata (RLS ENABLE+FORCE). Gli stati cambiano con UPDATE condizionati allo stato
 * di partenza (nessuna riga si cancella con DELETE: il file si azzera). Il file non esce mai da `leggiConFile` e non
 * finisce in nessun log ne' errore.
 */
@Injectable()
export class CopieDifferiteRepository {
  constructor(private readonly prisma: PrismaService) {}

  private nelTenant<R>(tenantId: string, fn: () => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, fn)
  }

  /** Il FIR come serve a «salva»; `null` se non esiste per l'azienda. */
  async leggiFirPerSalvataggio(tenantId: string, firId: string): Promise<FirPerSalvataggio | null> {
    return this.nelTenant(tenantId, async () => {
      const fir = await this.prisma.fIR.findFirst({
        where: { id: firId, tenantId },
        select: {
          status: true,
          continuitaPeriodoId: true,
          carrierCodiceFiscale: true,
          carrierPartitaIva: true,
          transportersAggiuntivi: { select: { codiceFiscale: true, partitaIva: true } },
        },
      })
      if (!fir) return null
      const vidimato = await this.prisma.rentriNumeroVidimato.findFirst({
        where: { tenantId, firId, stato: 'USATO' },
        select: { numeroFir: true },
      })
      const identificativi = await identificativiTenant(this.prisma, tenantId)
      const trasportatori = [
        { codiceFiscale: fir.carrierCodiceFiscale, partitaIva: fir.carrierPartitaIva },
        ...fir.transportersAggiuntivi,
      ]
      return {
        annullato: fir.status === 'CANCELLED',
        continuitaPeriodoId: fir.continuitaPeriodoId,
        aziendaTrasportatrice: trasportatori.some(t =>
          soggettoCoincide(identificativi, t.codiceFiscale, t.partitaIva)
        ),
        numeroVidimato: vidimato?.numeroFir ?? null,
      }
    })
  }

  /**
   * Il FIR del periodo che ha consumato quel numero vidimato (confronto senza separatori, come `stessoNumeroFir`), o
   * `null` se non c'e' o, per un caso anomalo, ce n'e' piu' d'uno: l'utente non sceglie il FIR, lo indica il numero.
   */
  async trovaFirPerNumero(
    tenantId: string,
    periodoId: string,
    numeroCompatto: string
  ): Promise<string | null> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.$queryRaw<Array<{ firId: string }>>`
        SELECT DISTINCT v."fir_id"::text AS "firId"
          FROM "rentri_numeri_vidimati" v
          JOIN "firs" f ON f."id" = v."fir_id" AND f."tenant_id" = v."tenant_id"
         WHERE v."tenant_id" = ${tenantId}::uuid
           AND v."stato"::text = 'USATO'
           AND f."continuita_periodo_id" = ${periodoId}::uuid
           AND upper(regexp_replace(v."numero_fir", '[[:space:]/_-]', '', 'g')) = ${numeroCompatto}`
      return righe.length === 1 ? righe[0].firId : null
    })
  }

  /**
   * Gli altri invii all'ente per lo stesso FIR con un file DIVERSO (impronta diversa o non nota): un altro invio li
   * duplicherebbe. `registrata` = una copia certa, e nessuna con questo stesso file (con lo stesso file il caso d'uso
   * del caricamento risponde «gia' presente» senza inviare); `incerta` = l'ultimo tentativo dall'esito incerto.
   * Conta anche le copie rimaste senza FIR ma con lo stesso numero (`numeroCompatto`: maiuscolo, senza separatori).
   */
  async altriInvii(
    tenantId: string,
    firId: string,
    numeroCompatto: string,
    sha256: string
  ): Promise<{ registrata: boolean; incerta: { dal: Date; nomeFile: string | null } | null }> {
    return this.nelTenant(tenantId, async () => {
      const copie = await this.prisma.firCopiaCartaceaRentri.findMany({
        where: {
          tenantId,
          verso: 'CARICATA',
          OR: [{ firId }, { firId: null, numeroFir: numeroCompatto }],
        },
        select: { identificativoEnte: true, sha256: true, caricataIl: true, nomeFile: true },
        orderBy: { caricataIl: { sort: 'desc', nulls: 'last' } },
      })
      const certe = copie.filter(c => !eEsitoIncerto(c))
      const stessoFile = certe.some(c => c.sha256 === sha256)
      const incerta = copie.find(c => eEsitoIncerto(c) && c.sha256 !== sha256)
      return {
        registrata: certe.length > 0 && !stessoFile,
        incerta:
          !stessoFile && incerta?.caricataIl
            ? { dal: incerta.caricataIl, nomeFile: incerta.nomeFile }
            : null,
      }
    })
  }

  async firAnnullato(tenantId: string, firId: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const fir = await this.prisma.fIR.findFirst({
        where: { id: firId, tenantId },
        select: { status: true },
      })
      return fir?.status === 'CANCELLED'
    })
  }

  /** Salva la scansione. Una sola in attesa per FIR: la seconda e' un 409 (si elimina quella salvata per sostituirla). */
  async salva(tenantId: string, nuova: NuovaCopiaDifferita): Promise<CopiaDifferitaMeta> {
    return this.nelTenant(tenantId, async () => {
      try {
        const r = await this.prisma.rentriCopiaCartaceaDifferita.create({
          data: {
            tenantId,
            firId: nuova.firId,
            periodoId: nuova.periodoId,
            numeroFir: nuova.numeroFir,
            dati: nuova.dati as unknown as Prisma.InputJsonValue,
            file: nuova.file,
            nomeFile: nuova.nomeFile,
            mime: nuova.mime,
            dimensioneByte: nuova.file.length,
            sha256: nuova.sha256,
            salvataDa: nuova.salvataDa,
          },
          select: SELECT_META,
        })
        return comeMeta(r)
      } catch (errore) {
        if (eViolazioneUnico(errore)) {
          throw DomainException.businessRuleViolation(
            'COPIA_DIFFERITA_GIA_SALVATA',
            'Per questo FIR c’è già una scansione salvata: eliminala prima di salvarne un’altra.'
          )
        }
        throw errore
      }
    })
  }

  /** Metadati delle scansioni dell'azienda (mai il file), dalla piu' recente. */
  async elenca(
    tenantId: string,
    filtro: { firId?: string; stati?: readonly StatoCopiaDifferita[] } = {}
  ): Promise<CopiaDifferitaMeta[]> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.rentriCopiaCartaceaDifferita.findMany({
        where: {
          tenantId,
          ...(filtro.firId ? { firId: filtro.firId } : {}),
          // `IN_CORSO` si legge sempre insieme a `IN_ERRORE`: quale dei due sia lo dice lo stato effettivo.
          ...(filtro.stati
            ? {
                stato: {
                  in: filtro.stati.includes('IN_ERRORE')
                    ? [...new Set([...filtro.stati, 'IN_CORSO'])]
                    : [...filtro.stati],
                },
              }
            : {}),
        },
        select: SELECT_META,
        orderBy: [{ salvataIl: 'desc' }, { id: 'asc' }],
      })
      const lette = righe.map(comeMeta)
      return filtro.stati ? lette.filter(r => filtro.stati?.includes(r.stato)) : lette
    })
  }

  /** Per ogni FIR indicato la scansione piu' recente non annullata (o `CARICATA`/in attesa), per l'elenco di riallineamento. */
  async perFir(
    tenantId: string,
    firIds: readonly string[]
  ): Promise<Map<string, CopiaDifferitaMeta>> {
    const out = new Map<string, CopiaDifferitaMeta>()
    if (firIds.length === 0) return out
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.rentriCopiaCartaceaDifferita.findMany({
        where: { tenantId, firId: { in: [...firIds] }, stato: { not: 'ANNULLATA' } },
        select: SELECT_META,
        orderBy: [{ salvataIl: 'desc' }, { id: 'asc' }],
      })
      for (const r of righe) if (!out.has(r.firId)) out.set(r.firId, comeMeta(r))
      return out
    })
  }

  /** La riga con il file e i dati, solo per caricarla; `null` se non c'e' o il file non c'e' piu'. */
  async leggiConFile(tenantId: string, id: string): Promise<CopiaDifferitaConFile | null> {
    return this.nelTenant(tenantId, async () => {
      const r = await this.prisma.rentriCopiaCartaceaDifferita.findFirst({
        where: { id, tenantId },
        select: { ...SELECT_META, file: true, dati: true },
      })
      if (!r) return null
      const meta = comeMeta(r)
      if (!r.file) return { ...meta, tenantId, file: Buffer.alloc(0), dati: r.dati as never }
      return {
        ...meta,
        tenantId,
        file: Buffer.from(r.file),
        dati: r.dati as unknown as DatiCopiaDifferita,
      }
    })
  }

  async leggi(tenantId: string, id: string): Promise<CopiaDifferitaMeta | null> {
    return this.nelTenant(tenantId, async () => {
      const r = await this.prisma.rentriCopiaCartaceaDifferita.findFirst({
        where: { id, tenantId },
        select: SELECT_META,
      })
      return r ? comeMeta(r) : null
    })
  }

  /**
   * Prende in carico la scansione con UN solo UPDATE condizionato (claim atomico): `true` solo per chi la porta a
   * `IN_CORSO`. Vale per `DA_CARICARE`/`IN_ERRORE` e per un `IN_CORSO` abbandonato da piu' di 15 minuti. Chi non
   * ottiene la riga non deve chiamare l'ente: un secondo POST duplicherebbe la copia per il produttore.
   */
  async reclama(tenantId: string, id: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: { id, tenantId, ...disponibili() },
        data: { stato: 'IN_CORSO', aggiornataIl: new Date() },
      })
      return count > 0
    })
  }

  /**
   * Chiude la scansione aperta (`CARICATA`) e ne cancella il file, ma SOLO se la copia registrata e' questo stesso file
   * e lo ha confermato l'esito del nostro invio. Una copia adottata dall'elenco dell'ente puo' essere un altro file: la
   * scansione resta com'e' (`DA_CONFERMARE`), perche' potrebbe essere l'unico esemplare.
   */
  async segnaCaricata(
    tenantId: string,
    id: string,
    copiaId: string
  ): Promise<EsitoChiusuraScansione> {
    return this.nelTenant(tenantId, async () => {
      const aperta = { id, tenantId, stato: { in: [...STATI_APERTI] } }
      const scansione = await this.prisma.rentriCopiaCartaceaDifferita.findFirst({
        where: aperta,
        select: { sha256: true },
      })
      if (!scansione) return 'NON_APERTA'
      const copia = await this.prisma.firCopiaCartaceaRentri.findFirst({
        where: { id: copiaId, tenantId, sha256: scansione.sha256, provenienza: 'ESITO_INVIO' },
        select: { id: true },
      })
      if (!copia) return 'DA_CONFERMARE'
      const adesso = new Date()
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: aperta,
        data: {
          stato: 'CARICATA',
          file: null,
          copiaId,
          erroreCodice: null,
          caricataIl: adesso,
          aggiornataIl: adesso,
        },
      })
      return count > 0 ? 'CARICATA' : 'NON_APERTA'
    })
  }

  /** Il caricamento e' finito senza inviare e senza errori: la scansione torna in attesa, col suo file. */
  async rilascia(tenantId: string, id: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: { id, tenantId, stato: { in: [...STATI_APERTI] } },
        data: { stato: 'DA_CARICARE', erroreCodice: null, aggiornataIl: new Date() },
      })
      return count > 0
    })
  }

  /** L'esito di un tentativo fallito: `IN_ERRORE` con il solo codice (mai il testo dell'ente, mai il file). */
  async segnaErrore(tenantId: string, id: string, codice: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: { id, tenantId, stato: { in: [...STATI_APERTI] } },
        data: { stato: 'IN_ERRORE', erroreCodice: codice.slice(0, 100), aggiornataIl: new Date() },
      })
      return count > 0
    })
  }

  /** Annulla (e cancella il file di) la scansione in attesa o abbandonata; `false` se non lo era. */
  async annulla(tenantId: string, id: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: { id, tenantId, ...disponibili() },
        data: { stato: 'ANNULLATA', file: null, aggiornataIl: new Date() },
      })
      return count > 0
    })
  }

  /** Annulla la scansione in attesa di un FIR (FIR annullato). Restituisce quante ne ha annullate. */
  async annullaPerFir(tenantId: string, firId: string): Promise<number> {
    return this.nelTenant(tenantId, async () => {
      const { count } = await this.prisma.rentriCopiaCartaceaDifferita.updateMany({
        where: { tenantId, firId, ...disponibili() },
        data: { stato: 'ANNULLATA', file: null, aggiornataIl: new Date() },
      })
      return count
    })
  }

  /**
   * La scansione aperta del FIR e' lo stesso file (stessa impronta) di una copia gia' registrata presso l'ente:
   * diventa `CARICATA` col riferimento a quella copia e il file si cancella. `true` se ne ha chiusa una. Se la copia non
   * e' confermata dal nostro invio il file resta, con il codice che lo dice all'utente.
   */
  async chiudiGiaRegistrata(tenantId: string, firId: string): Promise<boolean> {
    const aperta = await this.nelTenant(tenantId, async () =>
      this.prisma.rentriCopiaCartaceaDifferita.findFirst({
        where: { tenantId, firId, stato: { in: [...STATI_APERTI] } },
        select: { id: true, sha256: true, numeroFir: true },
      })
    )
    if (!aperta) return false
    const copia = await this.nelTenant(tenantId, async () =>
      this.prisma.firCopiaCartaceaRentri.findFirst({
        where: {
          tenantId,
          verso: 'CARICATA',
          sha256: aperta.sha256,
          NOT: { identificativoEnte: { startsWith: PREFISSO_ESITO_INCERTO } },
          OR: [{ firId }, { firId: null, numeroFir: normalizzaNumeroFir(aperta.numeroFir) }],
        },
        select: { id: true },
        // Prima quelle confermate dal nostro invio ('ESITO_INVIO' > 'ELENCO_ENTE'), poi le non note.
        orderBy: { provenienza: { sort: 'desc', nulls: 'last' } },
      })
    )
    if (!copia) return false
    const esito = await this.segnaCaricata(tenantId, aperta.id, copia.id)
    if (esito === 'DA_CONFERMARE') {
      await this.nelTenant(tenantId, async () =>
        this.prisma.rentriCopiaCartaceaDifferita.updateMany({
          // Non una con un caricamento in atto: il suo esito lo scrive chi la sta caricando.
          where: { id: aperta.id, tenantId, ...disponibili() },
          data: {
            stato: 'IN_ERRORE',
            erroreCodice: CODICE_COPIA_DA_CONFERMARE,
            aggiornataIl: new Date(),
          },
        })
      )
    }
    return esito === 'CARICATA'
  }

  /** Esiste una scansione `CARICATA` per il FIR (chiude la voce di riallineamento). */
  async caricataPerFir(tenantId: string, firId: string): Promise<boolean> {
    return this.nelTenant(tenantId, async () => {
      const n = await this.prisma.rentriCopiaCartaceaDifferita.count({
        where: { tenantId, firId, stato: 'CARICATA' },
      })
      return n > 0
    })
  }
}
