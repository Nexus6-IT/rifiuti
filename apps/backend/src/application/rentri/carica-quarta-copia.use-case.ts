import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import {
  verificaFirNonBloccato,
  verificaFirNonCartaceoContinuita,
} from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { RentriCopieClient } from '../../infrastructure/rentri/rentri-copie.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { haEsitoFinale } from './archivia-xfir-a-esito-finale'
import { CopiaRentri, ICopieRentriRepository } from './copie-rentri.port'
import { normalizzaNumeroFir } from './copia-cartacea-condizioni'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { IXfirRentriRepository } from './xfir-rentri.port'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'
import { EsitoIncertoEnteError } from '../../infrastructure/rentri/esito-incerto.error'

export interface ComandoCaricaQuartaCopia {
  firId: string
  tenantId: string
  /** Note per chi riceve la copia (facoltative). */
  note?: string
}

export interface EsitoCaricaQuartaCopia {
  copia: CopiaRentri
  /**
   * `true` se la copia c'era gia' (registrata da noi o gia' presso l'ente): niente e' stato caricato in questa
   * chiamata e non e' un errore.
   */
  giaPresente: boolean
}

/** Opzioni del polling sull'esito del caricamento (i test le accorciano). */
export interface OpzioniPollingCopia {
  intervalloMs?: number
  maxTentativi?: number
}

/** Una copia presso l'ente e l'unita' locale a cui risulta. */
interface CopiaTrovata {
  identificativo: string
  numIscrSito: string
}

/** Messaggio dell'ente su una risposta 400, per l'utente. */
function dettaglioEnte(errore: unknown): string {
  const dettaglio = (errore as { problemDetail?: unknown } | null)?.problemDetail
  const titolo = (errore as { problemTitle?: unknown } | null)?.problemTitle
  return [titolo, dettaglio]
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(': ')
}

/**
 * Quarta copia digitale (FIR in viaggio, P10): il destinatario chiude il ciclo del formulario restituendo all'ente
 * l'xFIR (`POST /copia-digitale/caricamento/{numero_fir}`, asincrono, con polling sull'esito). L'ente la rende poi
 * disponibile a produttore, trasportatori e intermediari.
 *
 * Precondizioni (contratto, formulari.yaml r. 3731): FIR `Accettato` o `RespintoAccettatoParzialmente`; l'azienda e'
 * il destinatario del FIR; unita' locale RENTRI configurata (che sia di recupero/smaltimento/centro di raccolta lo
 * verifica l'ente). L'xFIR e' l'ultimo archiviato (P9); se manca o e' di uno stato diverso dall'attuale, lo si
 * scarica prima.
 *
 * Idempotente: se la copia e' gia' registrata non si richiama l'ente; se l'ente risponde 400 si cerca fra le copie
 * gia' caricate dall'unita' locale (come faceva il gestionale precedente) e, se c'e', si registra senza errore.
 */
@Injectable()
export class CaricaQuartaCopiaUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly copieClient: RentriCopieClient,
    private readonly scarica: ScaricaXfirUseCase,
    private readonly xfirArchivio: IXfirRentriRepository,
    private readonly copie: ICopieRentriRepository,
    private readonly unitaLocale: RentriUnitaLocaleService,
    private readonly moduli: ModuliAttiviService,
    private readonly destinatarioCorrente: RisolviDestinatarioCorrente,
    private readonly logger: LoggerService,
    private readonly polling?: OpzioniPollingCopia
  ) {
    this.logger.setContext('CaricaQuartaCopiaUseCase')
  }

  async execute(comando: ComandoCaricaQuartaCopia): Promise<EsitoCaricaQuartaCopia> {
    const { firId, tenantId } = comando

    // --- Precondizioni locali, PRIMA di qualunque rete ---
    const fir = await this.leggiFir(firId, tenantId)
    await this.verificaModulo(tenantId)
    verificaFirNonBloccato(fir)
    verificaFirNonCartaceoContinuita(fir)
    const numeroFir = fir.rentriNumeroFir as string
    if (!haEsitoFinale(fir.rentriStatoFormulario)) {
      throw DomainException.businessRuleViolation(
        'COPIA_STATO_NON_AMMESSO',
        'La copia si restituisce quando il formulario è Accettato o RespintoAccettatoParzialmente: ' +
          `presso l'ente è «${fir.rentriStatoFormulario ?? 'sconosciuto'}».`
      )
    }
    if (!(await this.destinatarioCorrente.aziendaEDestinatario(fir, tenantId))) {
      throw DomainException.businessRuleViolation(
        'COPIA_SOLO_DESTINATARIO',
        'La copia digitale la restituisce il destinatario del formulario (l’ultimo indicato, se c’è un nuovo destinatario): la tua azienda non lo è per questo FIR.'
      )
    }
    const sede = await this.unitaLocale.getPrincipale(tenantId)
    if (!sede) {
      throw DomainException.businessRuleViolation(
        'UNITA_LOCALE_MANCANTE',
        'Configura prima la tua unità locale RENTRI: la copia si restituisce a nome di un’unità locale.'
      )
    }

    // --- Gia' registrata: nessuna chiamata all'ente ---
    const esistente = (await this.copie.elenca(tenantId, firId)).find(
      c => c.ruolo === 'DESTINATARIO'
    )
    if (esistente) return { copia: esistente, giaPresente: true }

    // Dopo il cambio della sede principale la copia puo' essere gia' presso l'ente a nome di un'altra sede.
    const sedi = [
      ...new Set([
        sede.numIscrSito,
        ...(await this.unitaLocale.listForTenant(tenantId)).map(s => s.numIscrSito),
      ]),
    ]
    const giaAltrove = await this.cercaPresso(sedi.slice(1), numeroFir, tenantId)
    if (giaAltrove) {
      const copia = await this.registra(tenantId, firId, numeroFir, giaAltrove, null)
      return { copia, giaPresente: true }
    }

    // --- xFIR da restituire: l'ultimo archiviato, rinfrescato se lo stato e' cambiato ---
    let xfir = await this.xfirArchivio.ultimo(tenantId, firId)
    if (!xfir || xfir.statoFormulario !== fir.rentriStatoFormulario) {
      await this.scarica.execute({ firId, tenantId, origine: 'MANUALE' })
      xfir = await this.xfirArchivio.ultimo(tenantId, firId)
    }
    if (!xfir) {
      throw DomainException.businessRuleViolation(
        'XFIR_NON_DISPONIBILE',
        "L'ente non ha ancora un xFIR per questo formulario: non c'è nulla da restituire."
      )
    }

    // --- Caricamento (asincrono) ---
    let trovata: CopiaTrovata | null = null
    let giaPresente = false
    try {
      const avvio = await this.copieClient.caricaCopiaDigitale(
        numeroFir,
        sede.numIscrSito,
        xfir.contenuto.toString('base64'),
        comando.note ? { note: comando.note.slice(0, 1000) } : undefined,
        tenantId
      )
      const esito = (await this.copieClient.attendiEsitoCaricamento(
        avvio.transazioneId,
        this.polling,
        tenantId
      )) as {
        errore?: boolean
        validazione?: unknown[]
        esito?: { identificativo?: string | null }
      } | null
      if (esito?.errore) {
        // «Gia' caricata» puo' arrivare anche nell'esito asincrono: si cerca comunque la copia presso l'ente.
        trovata = await this.cercaPresso(sedi, numeroFir, tenantId)
        if (!trovata) {
          throw DomainException.businessRuleViolation(
            'COPIA_RIFIUTATA_DALL_ENTE',
            `L'ente ha rifiutato la copia: ${this.messaggi(esito.validazione)}`
          )
        }
        giaPresente = true
      } else if (esito?.esito?.identificativo) {
        trovata = {
          identificativo: esito.esito.identificativo,
          numIscrSito: sede.numIscrSito,
        }
      }
    } catch (errore) {
      if (errore instanceof DomainException) throw errore
      const status = (errore as { status?: unknown } | null)?.status
      if (errore instanceof EsitoIncertoEnteError) {
        // Il POST e' partito una volta sola (5xx, timeout o connessione chiusa: mai ripetuto) e non si sa se l'ente
        // l'ha acquisito: come per il «gia' caricata», se la copia c'e' presso l'ente e' quella. Altrimenti (o se la
        // ricerca non riesce) l'esito resta incerto e risale: nulla si registra.
        trovata = await this.cercaPresso(sedi, numeroFir, tenantId)
        if (!trovata) throw errore
        giaPresente = true
      } else if (status === 400) {
        // «Gia' caricata» (o altro 400): si cerca la copia presso l'ente. Se c'e', e' quella.
        trovata = await this.cercaPresso(sedi, numeroFir, tenantId)
        if (!trovata) {
          throw DomainException.businessRuleViolation(
            'COPIA_RIFIUTATA_DALL_ENTE',
            `L'ente non accetta la copia: ${dettaglioEnte(errore) || 'richiesta non valida'}.`
          )
        }
        giaPresente = true
      } else if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_NON_CONSENTITA',
          "L'ente non consente a questa unità locale di restituire la copia (serve un'unità di recupero, smaltimento o centro di raccolta, destinataria del formulario)."
        )
      } else if (errore instanceof PollingNonConclusoError) {
        throw DomainException.businessRuleViolation(
          'COPIA_ELABORAZIONE_NON_CONCLUSA',
          "L'ente non ha ancora concluso il caricamento della copia: riprova fra qualche istante."
        )
      } else {
        throw errore
      }
    }

    // L'esito non porta l'identificativo: lo si cerca fra le copie caricate.
    trovata ??= await this.cercaPresso([sede.numIscrSito], numeroFir, tenantId)
    if (!trovata) {
      throw DomainException.businessRuleViolation(
        'COPIA_ESITO_ILLEGGIBILE',
        "L'ente ha accettato il caricamento ma non si trova la copia fra quelle caricate: riprova fra qualche istante."
      )
    }

    // Copia gia' presso l'ente: non si sa quale xFIR contenga, quindi niente sha di quello corrente.
    const copia = await this.registra(
      tenantId,
      firId,
      numeroFir,
      trovata,
      giaPresente ? null : xfir.sha256
    )
    this.logger.info('Copia digitale del formulario restituita', {
      firId,
      tenantId,
      numeroFir,
      giaPresente,
    })
    return { copia, giaPresente }
  }

  private registra(
    tenantId: string,
    firId: string,
    numeroFir: string,
    { identificativo, numIscrSito }: CopiaTrovata,
    xfirSha256: string | null
  ): Promise<CopiaRentri> {
    return this.copie.registra(tenantId, {
      firId,
      numeroFir,
      ruolo: 'DESTINATARIO',
      stato: 'CARICATA',
      identificativoEnte: identificativo,
      numIscrSito,
      xfirSha256,
      caricataIl: new Date(),
    })
  }

  /** La copia presso l'ente, cercata sulle sedi nell'ordine dato; una sede illeggibile non ferma le altre. */
  private async cercaPresso(
    sedi: string[],
    numeroFir: string,
    tenantId: string
  ): Promise<CopiaTrovata | null> {
    for (const numIscrSito of sedi) {
      try {
        const elenco = await this.copieClient.elencaCopieDigitaliCaricate(
          numIscrSito,
          { numeroFir },
          tenantId
        )
        const voce = elenco.risultati.find(
          r => normalizzaNumeroFir(r.numero_fir ?? '') === numeroFir && !!r.identificativo
        )
        if (voce?.identificativo) return { identificativo: voce.identificativo, numIscrSito }
      } catch (errore) {
        this.logger.warn('Ricerca della copia digitale gia caricata non riuscita', {
          tenantId,
          numeroFir,
          errore: errore instanceof Error ? errore.message : String(errore),
        })
      }
    }
    return null
  }

  private messaggi(validazione: unknown[] | undefined): string {
    const testi = (validazione ?? [])
      .map(m => {
        const v = m as { campo?: string; codice_messaggio?: string }
        return [v.campo, v.codice_messaggio].filter(Boolean).join(' ')
      })
      .filter(t => t !== '')
    return testi.length > 0 ? testi.join('; ') : 'nessun dettaglio'
  }

  private async leggiFir(firId: string, tenantId: string): Promise<FIR> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) {
      throw DomainException.notFound('FIR', firId)
    }
    if (!fir.rentriNumeroFir) {
      throw DomainException.businessRuleViolation(
        'FIR_NON_LEGATO_RENTRI',
        'Questo FIR non è legato a un formulario RENTRI: non c’è alcuna copia da restituire.'
      )
    }
    return fir
  }

  private async verificaModulo(tenantId: string): Promise<void> {
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: la copia non può essere restituita."
      )
    }
  }
}
