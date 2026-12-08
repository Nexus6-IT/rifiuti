import { Injectable } from '@nestjs/common'
import { createHash } from 'crypto'
import { LoggerService } from '../../core/logger/logger.service'
import { DomainException } from '../../domain/shared/domain-exception'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { RentriXfirClient } from '../../infrastructure/rentri/xfir/rentri-xfir.client'
import { IXfirRentriRepository, OrigineXfir, XfirArchiviatoSintesi } from './xfir-rentri.port'

/** Limite del contratto per l'xFIR (3 MB, come annotato nel client). Oltre, lo ZIP non si archivia. */
export const LIMITE_XFIR_BYTE = 3 * 1024 * 1024

/** Firma di un file ZIP (`PK\x03\x04`): l'unico controllo locale sul contenuto, nessuna esecuzione. */
const FIRMA_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04])

export interface ComandoScaricaXfir {
  firId: string
  tenantId: string
  origine: OrigineXfir
  /**
   * Se indicato (e riferito a un destinatario del FIR), l'ente restituisce solo le informazioni coperte da firme
   * riconducibili a lui. Un xFIR cosi' filtrato e' PARZIALE: non entra nell'archivio del FIR.
   */
  identificativoDestinatario?: string
  /**
   * Riscarico dopo una sorgente alterata (conservazione): se la riga archiviata con lo stesso hash ha byte che non
   * corrispondono piu' al suo hash, archivia una riga NUOVA (`riscarico` + 1) con i byte dell'ente; se e' integra
   * risponde `XFIR_INTEGRO` e non crea nulla. Incompatibile con l'xFIR filtrato per destinatario (parziale).
   */
  riscaricoDopoAlterazione?: boolean
}

export interface EsitoScaricaXfir {
  /** `false` se la stessa versione era gia' in archivio, o se l'xFIR e' filtrato e quindi non archiviato. */
  creato: boolean
  /** `false` per un xFIR filtrato per destinatario (consegnato all'utente ma non archiviato). */
  archiviato: boolean
  xfir: XfirArchiviatoSintesi | null
  nomeFile: string
  contenuto: Buffer
}

/**
 * Scarica l'xFIR del formulario dall'ente (`GET /{numero_fir}/xfir`, sincrono) e lo archivia in locale (FIR in
 * viaggio, P9). Lo ZIP si conserva cosi' com'e': si verificano solo dimensione, firma ZIP e hash (nessuna
 * esecuzione di contenuti di terzi). Una versione gia' in archivio (stesso hash) non crea una seconda riga.
 *
 * Un FIR di un altro tenant risponde NOT_FOUND come uno inesistente (non si conferma che l'id esiste).
 */
@Injectable()
export class ScaricaXfirUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly xfirClient: RentriXfirClient,
    private readonly archivio: IXfirRentriRepository,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('ScaricaXfirUseCase')
  }

  async execute(comando: ComandoScaricaXfir): Promise<EsitoScaricaXfir> {
    const { firId, tenantId, origine, identificativoDestinatario, riscaricoDopoAlterazione } =
      comando
    if (riscaricoDopoAlterazione && identificativoDestinatario) {
      throw DomainException.businessRuleViolation(
        'RISCARICO_NON_FILTRABILE',
        "Il riscarico riguarda l'xFIR intero: non si combina con il filtro per destinatario."
      )
    }

    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    if (!fir.rentriNumeroFir) {
      throw DomainException.businessRuleViolation(
        'FIR_NON_LEGATO_RENTRI',
        "Questo FIR non è legato a un formulario RENTRI: non c'è alcun xFIR da scaricare presso l'ente."
      )
    }
    const numeroFir = fir.rentriNumeroFir

    let risposta: Awaited<ReturnType<RentriXfirClient['scaricaXfir']>>
    try {
      risposta = await this.xfirClient.scaricaXfir(tenantId, numeroFir, identificativoDestinatario)
    } catch (errore) {
      throw this.traduciErroreEnte(errore)
    }

    const contenuto = this.leggiContenuto(risposta.contenutoBase64)
    const nomeFile = risposta.nomeFile?.slice(0, 255) || `xFIR-${numeroFir}.zip`

    if (identificativoDestinatario) {
      return { creato: false, archiviato: false, xfir: null, nomeFile, contenuto }
    }

    const sha256 = createHash('sha256').update(contenuto).digest('hex')
    const { creato, xfir, integro } = await this.archivio.salva(tenantId, firId, {
      numeroFir,
      contenuto,
      sha256,
      nomeFile,
      statoFormulario: fir.rentriStatoFormulario ?? null,
      origine,
      riscaricoDopoAlterazione,
    })
    if (riscaricoDopoAlterazione && integro) {
      throw DomainException.businessRuleViolation(
        'XFIR_INTEGRO',
        "L'xFIR archiviato è integro: non c'è nulla da riscaricare."
      )
    }

    // Nel log nessun id del FIR ne' numero del formulario: solo l'azienda e gli esiti.
    this.logger.info('xFIR del formulario RENTRI archiviato', {
      tenantId,
      creato,
      origine,
      riscarico: xfir.riscarico,
      dimensione: contenuto.length,
    })

    return { creato, archiviato: true, xfir, nomeFile, contenuto }
  }

  /** Decodifica e controlla il contenuto: presente, entro il limite, ZIP. Mai archiviare cio' che non lo e'. */
  private leggiContenuto(base64: string | undefined): Buffer {
    if (!base64) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_DISPONIBILE',
        "L'ente non ha ancora un xFIR per questo formulario."
      )
    }
    // Il base64 pesa 4/3 dello ZIP: il controllo sul testo evita di decodificare un file enorme.
    if (base64.length > Math.ceil((LIMITE_XFIR_BYTE * 4) / 3) + 4) {
      throw DomainException.businessRuleViolation(
        'XFIR_TROPPO_GRANDE',
        `L'xFIR supera il limite di ${LIMITE_XFIR_BYTE / (1024 * 1024)} MB: non viene archiviato.`
      )
    }
    const contenuto = Buffer.from(base64, 'base64')
    if (contenuto.length === 0) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_DISPONIBILE',
        "L'ente non ha ancora un xFIR per questo formulario."
      )
    }
    if (contenuto.length > LIMITE_XFIR_BYTE) {
      throw DomainException.businessRuleViolation(
        'XFIR_TROPPO_GRANDE',
        `L'xFIR supera il limite di ${LIMITE_XFIR_BYTE / (1024 * 1024)} MB: non viene archiviato.`
      )
    }
    if (!contenuto.subarray(0, FIRMA_ZIP.length).equals(FIRMA_ZIP)) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_VALIDO',
        "Il file ricevuto dall'ente non è un archivio xFIR (ZIP): non viene archiviato."
      )
    }
    return contenuto
  }

  private traduciErroreEnte(errore: unknown): unknown {
    // Risposta oltre il tetto HTTP (axios interrompe lo scaricamento): stesso esito del limite sul contenuto.
    if (
      errore instanceof Error &&
      (errore as { code?: unknown }).code === 'ERR_BAD_RESPONSE' &&
      /maxContentLength/i.test(errore.message)
    ) {
      return DomainException.businessRuleViolation(
        'XFIR_TROPPO_GRANDE',
        `L'xFIR supera il limite di ${LIMITE_XFIR_BYTE / (1024 * 1024)} MB: non viene archiviato.`
      )
    }
    const status = (errore as { status?: unknown } | null)?.status
    if (status === 404) {
      return DomainException.businessRuleViolation(
        'XFIR_NON_TROVATO',
        "L'ente non trova il formulario: l'xFIR non è disponibile."
      )
    }
    if (status === 403) {
      return DomainException.businessRuleViolation(
        'XFIR_NON_CONSENTITO',
        "L'ente non consente a questa azienda di scaricare l'xFIR del formulario."
      )
    }
    return errore
  }
}
