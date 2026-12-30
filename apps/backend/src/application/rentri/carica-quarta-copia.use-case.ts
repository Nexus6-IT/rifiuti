import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import {
  verificaFirNonBloccato,
  verificaFirNonCartaceoContinuita,
} from '../../domain/fir/guardia-invio-rentri'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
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
import {
  EsitoIncertoEnteError,
  eRichiestaNonPartita,
} from '../../infrastructure/rentri/esito-incerto.error'
import { eElencoNonLeggibile } from './errore-ente-sanificato'
import { STATUS_RIFIUTO_CERTO } from './carica-copia-cartacea.use-case'
import { richiestaDiConferma } from './richiesta-di-conferma'

export interface ComandoCaricaQuartaCopia {
  firId: string
  tenantId: string
  /** Note per chi riceve la copia (facoltative). */
  note?: string
  /** Chi la chiede, per la traccia di una conferma. */
  userId?: string | null
  /**
   * Restituisci anche se l'ente non permette di leggere le copie di un'altra unita' locale: la copia puo' risultare
   * doppia. E' cio' che il 409 `COPIA_SEDE_DA_CONFERMARE` ha mostrato a una persona: vale solo per quello.
   */
  confermaSede?: ConfermaSedeCopia
  /**
   * Invia di nuovo anche se il tentativo indicato e' rimasto senza esito: l'id mostrato dal 409
   * `COPIA_INVIO_PRECEDENTE_DA_CONFERMARE`. Vale solo per quel tentativo.
   */
  tentativoConfermato?: string
}

/** Cio' che la domanda sulla quarta copia mostra e che la conferma rimanda. */
export interface ConfermaSedeCopia {
  /** Le unita' locali il cui elenco non si e' potuto leggere. */
  nonVerificate: string[]
  /** L'unita' locale da cui la copia partira'. */
  principale: string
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

/** Un'unita' locale il cui elenco delle copie non si e' potuto leggere. */
interface SedeNonLetta {
  numIscrSito: string
  errore: unknown
}

/**
 * Tracce di un invio: l'avvio si scrive PRIMA del POST, la chiusura solo quando l'esito e' certo. Un avvio senza
 * chiusura (esito ignoto, processo interrotto) e' un tentativo aperto: la copia puo' essere arrivata.
 */
const AZIONE_AVVIO = 'RENTRI_COPIA_DIGITALE_INVIO_AVVIATO'
const AZIONE_CHIUSURA = 'RENTRI_COPIA_DIGITALE_INVIO_CHIUSO'

/** Entro questo tempo da un tentativo aperto l'ente puo' non mostrare ancora la copia: si aspetta. */
const ATTESA_TENTATIVO_MS = 10 * 60 * 1000

interface TentativoAperto {
  id: string
  createdAt: Date
}

const oraItaliana = (d: Date): string =>
  d.toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' })

const dataItaliana = (d: Date): string => d.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })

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
    private readonly prisma: PrismaService,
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
    const nonLette: SedeNonLetta[] = []
    // La principale si legge prima del POST solo con un tentativo aperto: la copia puo' essere arrivata.
    const aperto = await this.tentativoAperto(this.prisma, tenantId, firId)
    const daLeggere = aperto ? sedi : sedi.slice(1)
    const giaAltrove = await this.cercaPresso(daLeggere, numeroFir, tenantId, nonLette)
    if (giaAltrove) {
      const copia = await this.registra(tenantId, firId, numeroFir, giaAltrove, null)
      if (aperto) await this.chiudiTentativo(comando, aperto.id, 'COPIA_PRESENTE')
      return { copia, giaPresente: true }
    }
    if (aperto) this.verificaAttesa(aperto)
    const nonVerificate = this.verificaSediNonLette(comando, nonLette, sede.numIscrSito)

    if (aperto) this.verificaConferma(aperto, comando)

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

    // PRIMA del POST: senza traccia di chi ha confermato non si invia.
    if (nonVerificate.length > 0) {
      await this.prisma.activityLog.create({
        data: {
          tenantId,
          userId: comando.userId ?? null,
          firId,
          action: 'RENTRI_COPIA_DIGITALE_SEDE_NON_VERIFICATA_CONFERMATA',
          description:
            'Confermata la restituzione della copia digitale: potrebbe risultare doppia presso l’ente',
          metadata: { numeroFir, unitaLocaliNonVerificate: nonVerificate },
        },
      })
    }

    // --- Caricamento (asincrono) ---
    const tentativo = await this.avviaTentativo(comando, numeroFir, sede.numIscrSito)
    if (tentativo === null) {
      const copia = (await this.copie.elenca(tenantId, firId)).find(c => c.ruolo === 'DESTINATARIO')
      return { copia: copia as CopiaRentri, giaPresente: true }
    }
    /** L'ente non ha la copia e non l'avra': si puo' riprovare senza domande. */
    const rifiutoCerto = () => this.chiudiTentativo(comando, tentativo.id, 'RIFIUTO_CERTO')
    let trovata: CopiaTrovata | null = null
    let giaPresente = false
    /** Il POST e' stato accettato: da qui un guasto lascia l'esito ignoto. */
    let avviato = false
    try {
      const avvio = await this.copieClient.caricaCopiaDigitale(
        numeroFir,
        sede.numIscrSito,
        xfir.contenuto.toString('base64'),
        comando.note ? { note: comando.note.slice(0, 1000) } : undefined,
        tenantId
      )
      avviato = true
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
          await rifiutoCerto()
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
      const status = (errore as { status?: unknown } | null)?.status
      // Richiesta mai partita, o risposta con cui l'ente dice di non averla acquisita. 400, 403 e 404 si chiudono piu'
      // sotto: sul 400 prima si cerca la copia.
      const nonAcquisita =
        eRichiestaNonPartita(errore) ||
        (typeof status === 'number' &&
          ![400, 403, 404].includes(status) &&
          STATUS_RIFIUTO_CERTO.has(status))
      if (!avviato && nonAcquisita) await rifiutoCerto()
      if (errore instanceof DomainException) throw errore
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
          if (!avviato) await rifiutoCerto()
          throw DomainException.businessRuleViolation(
            'COPIA_RIFIUTATA_DALL_ENTE',
            `L'ente non accetta la copia: ${dettaglioEnte(errore) || 'richiesta non valida'}.`
          )
        }
        giaPresente = true
      } else if (status === 403 || status === 404) {
        if (!avviato) await rifiutoCerto()
        throw DomainException.businessRuleViolation(
          'COPIA_NON_CONSENTITA',
          "L'ente non consente a questa unità locale di restituire la copia (serve un'unità di recupero, smaltimento o centro di raccolta, destinataria del formulario)."
        )
      } else if (errore instanceof PollingNonConclusoError) {
        throw DomainException.businessRuleViolation(
          'COPIA_ELABORAZIONE_NON_CONCLUSA',
          `L'ente non ha ancora concluso il caricamento della copia. ${this.quandoRiprovare(tentativo)}`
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
        `L'ente ha accettato il caricamento ma non si trova la copia fra quelle caricate. ${this.quandoRiprovare(tentativo)}`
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
    await this.chiudiTentativo(comando, tentativo.id, 'COPIA_PRESENTE')
    this.logger.info('Copia digitale del formulario restituita', {
      firId,
      tenantId,
      numeroFir,
      giaPresente,
    })
    return { copia, giaPresente }
  }

  /** Il tentativo senza chiusura, se c'e': sotto il blocco del FIR ne resta aperto al massimo uno. */
  private async tentativoAperto(
    db: Pick<PrismaService, 'activityLog'>,
    tenantId: string,
    firId: string
  ): Promise<TentativoAperto | null> {
    const righe = await db.activityLog.findMany({
      where: { tenantId, firId, action: { in: [AZIONE_AVVIO, AZIONE_CHIUSURA] } },
      select: { id: true, action: true, createdAt: true, metadata: true },
      orderBy: { createdAt: 'desc' },
    })
    const chiusi = new Set(
      righe
        .filter(r => r.action === AZIONE_CHIUSURA)
        .map(r => (r.metadata as { tentativo?: string } | null)?.tentativo)
    )
    return righe.find(r => r.action === AZIONE_AVVIO && !chiusi.has(r.id)) ?? null
  }

  /** Dopo un POST accettato e senza copia in mano: il tentativo resta aperto, con la stessa finestra. */
  private quandoRiprovare({ createdAt }: TentativoAperto): string {
    const da = oraItaliana(new Date(createdAt.getTime() + ATTESA_TENTATIVO_MS))
    return `Riprova dalle ${da}: se l’ente mostra la copia la registriamo, altrimenti ti chiediamo se inviarla di nuovo.`
  }

  private verificaAttesa({ createdAt }: TentativoAperto): void {
    const riprova = new Date(createdAt.getTime() + ATTESA_TENTATIVO_MS)
    if (Date.now() >= riprova.getTime()) return
    throw DomainException.businessRuleViolation(
      'COPIA_INVIO_IN_ATTESA',
      `Un invio di questa copia delle ${oraItaliana(createdAt)} è in corso o non ha avuto un esito certo, e l’ente non la mostra ancora: la copia non è stata inviata di nuovo. Riprova dalle ${oraItaliana(riprova)}.`
    )
  }

  private verificaConferma(
    { id, createdAt }: TentativoAperto,
    { tentativoConfermato }: ComandoCaricaQuartaCopia
  ): void {
    if (tentativoConfermato === id) return
    throw richiestaDiConferma(
      'COPIA_INVIO_PRECEDENTE_DA_CONFERMARE',
      `L’invio di questa copia del ${dataItaliana(createdAt)} alle ${oraItaliana(createdAt)} non ha avuto un esito certo. L’ente non la mostra, ma l’invio può essere arrivato: se la mandi di nuovo può risultare due volte presso l’ente. Controlla sul portale RENTRI, poi conferma se vuoi inviarla lo stesso.`,
      { tentativo: id }
    )
  }

  /**
   * Controllo dei tentativi e scrittura dell'avvio insieme, sotto il blocco del FIR (lo stesso di `riservaEstratta`):
   * due richieste simultanee non passano entrambe. La chiamata all'ente resta fuori dalla transazione.
   * `null`: la copia e' stata registrata mentre si leggeva l'ente, e non c'e' nulla da inviare.
   */
  private avviaTentativo(
    comando: ComandoCaricaQuartaCopia,
    numeroFir: string,
    numIscrSito: string
  ): Promise<TentativoAperto | null> {
    const { tenantId, firId, userId } = comando
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      const aperto = await this.tentativoAperto(tx, tenantId, firId)
      // Dopo i tentativi, non prima: un tentativo si chiude solo a copia gia' registrata.
      const registrata = await tx.firCopiaRentri.findFirst({
        where: { tenantId, firId, ruolo: 'DESTINATARIO' },
        select: { id: true },
      })
      if (registrata) return null
      const base = { tenantId, userId: userId ?? null, firId }
      if (aperto) {
        this.verificaAttesa(aperto)
        this.verificaConferma(aperto, comando)
        await tx.activityLog.create({
          data: {
            ...base,
            action: AZIONE_CHIUSURA,
            description: 'Confermato un nuovo invio della copia digitale dopo un esito non certo',
            metadata: { numeroFir, tentativo: aperto.id, motivo: 'NUOVO_INVIO_CONFERMATO' },
          },
        })
      }
      const avvio = await tx.activityLog.create({
        data: {
          ...base,
          action: AZIONE_AVVIO,
          description: 'Invio della copia digitale all’ente',
          metadata: { numeroFir, numIscrSito },
        },
      })
      return avvio
    })
  }

  /** Se la chiusura non si scrive il tentativo resta aperto (lato sicuro) e resta l'esito dell'invio. */
  private async chiudiTentativo(
    { tenantId, firId, userId }: ComandoCaricaQuartaCopia,
    tentativo: string,
    motivo: 'RIFIUTO_CERTO' | 'COPIA_PRESENTE'
  ): Promise<void> {
    try {
      await this.prisma.activityLog.create({
        data: {
          tenantId,
          userId: userId ?? null,
          firId,
          action: AZIONE_CHIUSURA,
          description: 'Invio della copia digitale concluso',
          metadata: { tentativo, motivo },
        },
      })
    } catch (errore) {
      this.logger.warn('Chiusura del tentativo di invio della quarta copia non scritta', {
        tenantId,
        firId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
    }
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

  /**
   * Prima del POST, con la copia non trovata altrove: di una sede non letta non si sa se ce l'abbia gia'. Se l'ente
   * ne rifiuta l'elenco (riprovare non serve) decide una persona; per ogni altro guasto non si invia. Restituisce le
   * sedi non controllate che la persona ha accettato.
   */
  private verificaSediNonLette(
    comando: ComandoCaricaQuartaCopia,
    nonLette: SedeNonLetta[],
    principale: string
  ): string[] {
    const nostro = nonLette.find(
      n => n.errore instanceof DomainException || eRichiestaNonPartita(n.errore)
    )
    if (nostro) throw nostro.errore
    const daRiprovare = nonLette.filter(n => !eElencoNonLeggibile(n.errore))
    if (daRiprovare.length > 0) {
      throw DomainException.businessRuleViolation(
        'COPIA_ELENCO_NON_LEGGIBILE',
        `L’ente non mostra in questo momento le copie già caricate dall’unità locale ${daRiprovare.map(n => n.numIscrSito).join(', ')}: la copia non è stata inviata, per non caricarla due volte. Riprova fra qualche minuto.`
      )
    }
    const sedi = nonLette.map(n => n.numIscrSito)
    const confermata = comando.confermaSede
    const vale =
      confermata?.principale === principale && sedi.every(s => confermata.nonVerificate.includes(s))
    if (sedi.length > 0 && !vale) {
      throw richiestaDiConferma(
        'COPIA_SEDE_DA_CONFERMARE',
        `L’ente non permette di leggere le copie caricate dall’unità locale ${sedi.join(', ')}: non si può sapere se la copia di questo FIR è già stata restituita da lì. Se la restituisci dall’unità locale principale ${principale}, può risultare due volte presso l’ente. Controlla sul portale RENTRI, poi conferma se vuoi inviarla lo stesso.`,
        { nonVerificate: sedi, principale }
      )
    }
    return sedi
  }

  /**
   * La copia presso l'ente, cercata sulle sedi nell'ordine dato; una sede illeggibile non ferma le altre e, se
   * richiesto, finisce in `nonLette`.
   */
  private async cercaPresso(
    sedi: string[],
    numeroFir: string,
    tenantId: string,
    nonLette?: SedeNonLetta[]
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
        nonLette?.push({ numIscrSito, errore })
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
