// Archiviazione unica delle fatture ricevute (4.5p): la usano il caricamento manuale e il provider.
//
// Ordine: apertura e lettura del file (puo' durare secondi) FUORI dalla transazione; identita'
// dell'azienda e controllo del cessionario; poi UNA transazione nel contesto dell'azienda, con un
// advisory lock per azienda, cosi' due archiviazioni non gareggiano sulla chiave anti-doppione.
// Il file si salva solo se almeno una fattura e' nuova. Se a mano arriva come vera una fattura che in
// archivio c'e' solo come prova, non si scrive nulla finche' chi carica non conferma. Nei log nessun dato della fattura.
import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import {
  cessionarioEAzienda,
  chiaveCedente,
} from '../../../domain/fatturazione/ricevute/identita-fiscale'
import type { AmbienteSdi, CodiceProviderSdi } from '../../../domain/fatturazione/sdi/codici'
import {
  apriFileFattura,
  nomePulito,
} from '../../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import {
  leggiFatturaPa,
  type BodyLetto,
  type FatturaPaLetta,
} from '../../../infrastructure/fatturapa/ricevute/leggi-fattura-pa'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'

export type OrigineArchiviazione =
  | {
      tipo: 'CARICAMENTO'
      utenteId: string
      /** Chi carica sa che la fattura e' gia' in archivio come prova e la archivia come vera. */
      confermaProva?: boolean
    }
  | { tipo: 'PROVIDER'; provider: CodiceProviderSdi; ambiente: AmbienteSdi; idProvider: string }

export type MotivoRifiuto =
  | 'FILE_NON_VALIDO'
  | 'CESSIONARIO_DIVERSO'
  | 'AZIENDA_SENZA_IDENTITA_FISCALE'

export interface EsitoFatturaArchiviata {
  id: string
  numero: string
  data: string
  cedente: string
  tipoDocumento: string
  /** `DI_PROVA`: in archivio c'e' solo quella di prova (`id` e' il suo). */
  esito: 'NUOVA' | 'GIA_PRESENTE' | 'DI_PROVA'
}

export interface EsitoArchiviazioneFile {
  nomeFile: string
  /** `DA_CONFERMARE`: nulla e' stato scritto; `fatture` elenca quelle gia' in archivio come prova. */
  esito: 'ARCHIVIATO' | 'GIA_PRESENTE' | 'RIFIUTATO' | 'DA_CONFERMARE'
  motivo: MotivoRifiuto | null
  /** Testi per l'utente (dal lettore o dal controllo del cessionario). */
  motivi: string[]
  fatture: EsitoFatturaArchiviata[]
}

/**
 * Tetto alle fatture di un file: un lotto di migliaia di body sta in 5 MB ma non nel timeout della
 * transazione, che nel frattempo tiene il lock dell'azienda.
 */
export const FATTURE_MASSIME_PER_FILE = 1000
/** Lunghezza di `cedente_id` e `cessionario_id`. */
const LUNGHEZZA_CHIAVE_FISCALE = 40
/** Lunghezza di `id_provider`. */
const LUNGHEZZA_ID_PROVIDER = 100
/** L'attesa del lock conta nel timeout: piu' largo dei 5 secondi di default. */
const OPZIONI_TRANSAZIONE = { maxWait: 10_000, timeout: 30_000 }

/** Quanto serve alle scritture: la fattura letta e il file originale. */
interface DaArchiviare {
  tenantId: string
  origine: OrigineArchiviazione
  nomeFile: string
  contenuto: Buffer
  sha256: string
  firmato: boolean
  fattura: FatturaPaLetta
  cedenteId: string
  cessionarioId: string
}

const sha256 = (dati: Buffer | string): string => createHash('sha256').update(dati).digest('hex')

const eDiProva = (o: OrigineArchiviazione): boolean =>
  o.tipo === 'PROVIDER' && o.ambiente === 'SANDBOX'

/** L'id com'e', oppure la sua impronta se non sta nella colonna o ha caratteri di controllo. */
const idProviderDaSalvare = (id: string): string =>
  id.length <= LUNGHEZZA_ID_PROVIDER && !/\p{Cc}/u.test(id) ? id : `sha:${sha256(id)}`

const esitoFattura = (
  d: DaArchiviare,
  body: BodyLetto,
  id: string,
  esito: EsitoFatturaArchiviata['esito']
): EsitoFatturaArchiviata => ({
  id,
  numero: body.numero,
  data: body.data,
  cedente: d.fattura.cedente.denominazione,
  tipoDocumento: body.tipoDocumento,
  esito,
})

function esitoDelFile(fatture: EsitoFatturaArchiviata[]): EsitoArchiviazioneFile['esito'] {
  if (fatture.some(f => f.esito === 'DI_PROVA')) return 'DA_CONFERMARE'
  return fatture.some(f => f.esito === 'NUOVA') ? 'ARCHIVIATO' : 'GIA_PRESENTE'
}

@Injectable()
export class ArchiviaFattureRicevuteService {
  private readonly logger = new Logger(ArchiviaFattureRicevuteService.name)

  constructor(private readonly prisma: PrismaService) {}

  async archivia(
    tenantId: string,
    file: { nomeFile: string; contenuto: Buffer },
    origine: OrigineArchiviazione
  ): Promise<EsitoArchiviazioneFile> {
    const nomeFile = nomePulito(file.nomeFile)
    const rifiuta = (motivo: MotivoRifiuto, motivi: string[]): EsitoArchiviazioneFile => ({
      nomeFile,
      esito: 'RIFIUTATO',
      motivo,
      motivi,
      fatture: [],
    })

    const aperto = apriFileFattura(nomeFile, file.contenuto)
    if (!aperto.ok) return rifiuta('FILE_NON_VALIDO', [aperto.motivo])
    const letto = leggiFatturaPa(aperto.xml)
    if (!letto.ok) return rifiuta('FILE_NON_VALIDO', letto.motivi)
    const { cedente, cessionario, bodies } = letto.fattura
    if (bodies.length > FATTURE_MASSIME_PER_FILE) {
      return rifiuta('FILE_NON_VALIDO', [
        `lotto con troppe fatture (massimo ${FATTURE_MASSIME_PER_FILE})`,
      ])
    }

    return nelContestoTenant(tenantId, async () => {
      const azienda = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { partitaIva: true, codiceFiscale: true },
      })
      if (!azienda?.partitaIva?.trim() && !azienda?.codiceFiscale?.trim()) {
        return rifiuta('AZIENDA_SENZA_IDENTITA_FISCALE', [
          "Completare la partita IVA o il codice fiscale dell'azienda prima di archiviare le fatture ricevute",
        ])
      }
      if (!cessionarioEAzienda(cessionario, azienda)) {
        // Un codice estero va col suo paese: da solo puo' sembrare una partita IVA italiana.
        const paese = cessionario.idPaese?.toUpperCase()
        const intestatario =
          (cessionario.idCodice &&
            `${paese && paese !== 'IT' ? paese : ''}${cessionario.idCodice}`) ??
          cessionario.codiceFiscale ??
          'un destinatario senza identificativo fiscale'
        return rifiuta('CESSIONARIO_DIVERSO', [
          `La fattura è intestata a ${intestatario}, non a questa azienda`,
        ])
      }
      // Non nulle: il lettore vuole l'identificativo del cedente e il cessionario e' l'azienda.
      const cedenteId = chiaveCedente(cedente)!
      const cessionarioId = chiaveCedente(cessionario)!
      // Il maiuscolo puo' allungare il testo (ß diventa SS): oltre la colonna e' un file da rifiutare.
      if (Math.max(cedenteId.length, cessionarioId.length) > LUNGHEZZA_CHIAVE_FISCALE) {
        return rifiuta('FILE_NON_VALIDO', ['identificativo fiscale non valido'])
      }

      const fatture = await this.scrivi({
        tenantId,
        origine,
        nomeFile,
        contenuto: file.contenuto,
        sha256: sha256(file.contenuto),
        firmato: aperto.firmato,
        fattura: letto.fattura,
        cedenteId,
        cessionarioId,
      })
      return {
        nomeFile,
        esito: esitoDelFile(fatture),
        motivo: null,
        motivi: [],
        fatture,
      }
    })
  }

  /**
   * Una transazione per file: o entrano tutte le fatture nuove e il loro originale, o nulla. Se serve
   * una conferma, restituisce solo le fatture che la chiedono.
   */
  private scrivi(d: DaArchiviare): Promise<EsitoFatturaArchiviata[]> {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`fatture_ricevute:${d.tenantId}`}, 0))`

      if (d.origine.tipo === 'CARICAMENTO' && !d.origine.confermaProva) {
        const diProva = await this.soloDiProva(tx, d)
        if (diProva.length > 0) return diProva
      }

      let fileId: string | null = null
      const esiti: EsitoFatturaArchiviata[] = []
      for (const body of d.fattura.bodies) {
        let id = await this.giaPresente(tx, d, body)
        let esito: EsitoFatturaArchiviata['esito'] = 'GIA_PRESENTE'
        if (id === null) {
          fileId ??= await this.salvaFile(tx, d)
          id = await this.inserisci(tx, d, body, fileId)
          if (id !== null) esito = 'NUOVA'
          else id = await this.giaPresente(tx, d, body)
          if (id === null) throw new Error('fattura ricevuta non inserita e non trovata')
        }
        if (esito === 'GIA_PRESENTE') await this.aggiungiCanale(tx, id, d)
        esiti.push(esitoFattura(d, body, id, esito))
      }
      return esiti
    }, OPZIONI_TRANSAZIONE)
  }

  /** Le fatture del file che in archivio ci sono come prova (stessa chiave o stesso file) e non come vere. */
  private async soloDiProva(
    tx: Prisma.TransactionClient,
    d: DaArchiviare
  ): Promise<EsitoFatturaArchiviata[]> {
    const [{ esistono }] = await tx.$queryRaw<{ esistono: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM "fatture_ricevute"
        WHERE tenant_id = ${d.tenantId}::uuid AND ambiente = 'SANDBOX') AS esistono`
    if (!esistono) return []
    const trovate: EsitoFatturaArchiviata[] = []
    for (const body of d.fattura.bodies) {
      const [prova] = await tx.$queryRaw<{ id: string }[]>`
        SELECT f.id::text AS id FROM "fatture_ricevute" f
          JOIN "file_fatture_ricevute" o ON o.id = f.file_id AND o.tenant_id = f.tenant_id
         WHERE f.tenant_id = ${d.tenantId}::uuid AND f.ambiente = 'SANDBOX'
           AND ((f.cedente_id = ${d.cedenteId} AND f.tipo_documento = ${body.tipoDocumento}
                 AND f.numero = ${body.numero} AND f.data = ${body.data}::date)
             OR (o.sha256 = ${d.sha256} AND f.indice_body = ${body.indice}::smallint))
         LIMIT 1`
      if (prova && (await this.giaPresente(tx, d, body)) === null) {
        trovate.push(esitoFattura(d, body, prova.id, 'DI_PROVA'))
      }
    }
    return trovate
  }

  /** Una fattura di prova e una vera con la stessa chiave sono due fatture diverse. */
  private async giaPresente(
    tx: Prisma.TransactionClient,
    d: DaArchiviare,
    body: BodyLetto
  ): Promise<string | null> {
    const [riga] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM "fatture_ricevute"
       WHERE tenant_id = ${d.tenantId}::uuid AND cedente_id = ${d.cedenteId}
         AND tipo_documento = ${body.tipoDocumento} AND numero = ${body.numero}
         AND data = ${body.data}::date
         AND (ambiente IS NOT DISTINCT FROM 'SANDBOX') = ${eDiProva(d.origine)}::boolean`
    return riga?.id ?? null
  }

  /** I canali passano solo da false a true (trigger): si scrive solo se quello di arrivo e' nuovo. */
  private async aggiungiCanale(
    tx: Prisma.TransactionClient,
    id: string,
    { tenantId, origine }: DaArchiviare
  ): Promise<void> {
    if (origine.tipo === 'PROVIDER') {
      await tx.$executeRaw`
        UPDATE "fatture_ricevute" SET da_provider = true, updated_at = now()
         WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND NOT da_provider`
    } else {
      await tx.$executeRaw`
        UPDATE "fatture_ricevute" SET da_caricamento = true, updated_at = now()
         WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid AND NOT da_caricamento`
    }
  }

  /**
   * Id del file originale, inserito una volta sola per impronta. La INSERT puo' scontrarsi con
   * l'unico dell'impronta o con quello dell'id del provider: `ON CONFLICT` senza bersaglio li
   * copre entrambi e poi si guarda quale dei due era.
   */
  private async salvaFile(tx: Prisma.TransactionClient, d: DaArchiviare): Promise<string> {
    const idProvider =
      d.origine.tipo === 'PROVIDER' ? idProviderDaSalvare(d.origine.idProvider) : null

    const inserito = await this.inserisciFile(tx, d, idProvider)
    if (inserito) return inserito

    const [stesso] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM "file_fatture_ricevute"
       WHERE tenant_id = ${d.tenantId}::uuid AND sha256 = ${d.sha256}`
    if (stesso) return stesso.id

    // L'id del provider e' gia' di un file con un ALTRO contenuto: le fatture nuove non si legano a
    // quello e non si perdono. Il loro originale entra con l'impronta al posto dell'id.
    const [vecchio] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM "file_fatture_ricevute"
       WHERE tenant_id = ${d.tenantId}::uuid AND id_provider = ${idProvider}`
    const conImpronta = await this.inserisciFile(tx, d, `sha:${d.sha256}`)
    if (!conImpronta) throw new Error('file della fattura ricevuta non inserito')
    this.logger.warn(
      `Id del provider riusato con un altro contenuto (azienda ${d.tenantId}, ` +
        `file ${vecchio?.id}, nuovo file ${conImpronta})`
    )
    return conImpronta
  }

  private async inserisciFile(
    tx: Prisma.TransactionClient,
    d: DaArchiviare,
    idProvider: string | null
  ): Promise<string | null> {
    const provider = d.origine.tipo === 'PROVIDER' ? d.origine.provider : null
    const utenteId = d.origine.tipo === 'CARICAMENTO' ? d.origine.utenteId : null
    const [riga] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "file_fatture_ricevute"
        (tenant_id, nome_file, contenuto, sha256, dimensione, firmato, origine, provider,
         id_provider, caricato_da)
      VALUES (${d.tenantId}::uuid, ${d.nomeFile}, ${d.contenuto}, ${d.sha256},
        ${d.contenuto.length}::int, ${d.firmato}, ${d.origine.tipo}::origine_fattura_ricevuta,
        ${provider}, ${idProvider}, ${utenteId}::uuid)
      ON CONFLICT DO NOTHING
      RETURNING id::text AS id`
    return riga?.id ?? null
  }

  private async inserisci(
    tx: Prisma.TransactionClient,
    d: DaArchiviare,
    body: BodyLetto,
    fileId: string
  ): Promise<string | null> {
    const daProvider = d.origine.tipo === 'PROVIDER'
    const ambiente = d.origine.tipo === 'PROVIDER' ? d.origine.ambiente : null
    const utenteId = d.origine.tipo === 'CARICAMENTO' ? d.origine.utenteId : null
    const dati = JSON.stringify({
      cedente: d.fattura.cedente,
      causale: body.causale,
      righe: body.righe,
      riepiloghi: body.riepiloghi,
      pagamento: body.pagamento,
      allegati: body.allegati,
      totaleCalcolato: body.totaleCalcolato,
    })
    const [riga] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "fatture_ricevute"
        (tenant_id, file_id, indice_body, cedente_id, cedente_denominazione, tipo_documento,
         numero, data, totale, divisa, cessionario_id, dati, origine, da_provider,
         da_caricamento, caricata_da, ambiente)
      VALUES (${d.tenantId}::uuid, ${fileId}::uuid, ${body.indice}::smallint, ${d.cedenteId},
        ${d.fattura.cedente.denominazione}, ${body.tipoDocumento}, ${body.numero},
        ${body.data}::date, ${body.totale}::numeric, ${body.divisa}, ${d.cessionarioId},
        ${dati}::jsonb, ${d.origine.tipo}::origine_fattura_ricevuta, ${daProvider},
        ${!daProvider}, ${utenteId}::uuid, ${ambiente})
      ON CONFLICT DO NOTHING
      RETURNING id::text AS id`
    return riga?.id ?? null
  }
}
