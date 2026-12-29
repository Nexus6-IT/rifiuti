import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { RentriUnitaLocaleService } from '../../../infrastructure/rentri/rentri-unita-locale.service'
import { RentriScortaRepository } from '../../../infrastructure/persistence/rentri-scorta.repository'
import { RentriVidimazioneClient } from '../../../infrastructure/rentri/rentri-vidimazione.client'
import { ContinuitaAttivaService } from '../continuita/continuita-attiva.service'
import { StatoEnteLettore } from '../continuita/stato-ente-lettore.port'
import { risolviCfTenant } from './risolvi-cf-tenant'
import { RisolviNumeroVidimatoPerEmissione } from './risolvi-numero-vidimato-per-emissione'
import { SedePrincipaleNonAttivaError } from './sede-principale-non-attiva'

export interface EsitoEmissionePossibile {
  possibile: boolean
  motivo?: string
  numeriDisponibili: number
  /**
   * L'emissione di un FIR di questo tenant consuma un numero dalla scorta (modulo rentri,
   * AUTOMATICA/IBRIDA, certificato, sede principale). Se false, `possibile`/`motivo` descrivono la
   * scorta ma NON bloccano l'emissione: la UI non deve avvisare.
   */
  scortaRichiesta: boolean
  /** Scorta non vuota ma sotto la soglia configurata della sede (`dimensioneScortaDesiderata`). */
  inEsaurimento: boolean
  /** Soglia della sede; null se non configurata (nessuna soglia inventata: mai «in esaurimento»). */
  soglia: number | null
  /**
   * Presente SOLO con la continuita' RENTRI attiva (K10): la scorta e' l'unica fonte di numeri. Se l'ente non
   * vidima (`vidimazioneNonRifornibile`) i numeri rimasti non si possono rifornire finche' l'ente non torna.
   */
  continuita?: { vidimazioneNonRifornibile: boolean }
}

/**
 * `GET /rentri/emissione-possibile` (R6) — il differenziatore del punto 4
 * dell'audit (v. `docs/audits/rentri-blocchi-come-fanno-gli-altri-2026-09-11.md`):
 * tutti i gestionali esaminati scoprono l'assenza di un numero disponibile
 * SOLO al salvataggio del FIR già compilato. Qui si può interrogare PRIMA,
 * es. all'apertura della schermata "nuovo FIR".
 *
 * Tre esiti possibili, in ordine di diagnosi (dal più al meno grave):
 * 1. Nessuna unità locale RENTRI configurata per il tenant → non c'è
 *    nemmeno una sede da cui emettere.
 * 2. Scorta vuota E nessun blocco attivo presso l'ente per quella sede →
 *    il problema è a monte, sul portale RENTRI (il messaggio lo dice
 *    esplicitamente, non lascia indovinare dove andare).
 * 3. Scorta vuota ma un blocco esiste (predefinito già configurato) →
 *    basta vidimare un lotto, non serve andare sul portale.
 *
 * Il caso 2 richiede una lettura remota (`elencaBlocchi`) SOLO quando la
 * scorta locale è già vuota: nel caso comune (scorta disponibile) questo
 * use case non contatta mai l'ente, restando veloce per una chiamata pensata
 * per essere fatta ad ogni apertura della schermata di emissione.
 */
@Injectable()
export class VerificaEmissionePossibileRentriUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly unitaLocaleService: RentriUnitaLocaleService,
    private readonly scortaRepo: RentriScortaRepository,
    private readonly vidimazioneClient: RentriVidimazioneClient,
    private readonly sorgenteScorta: RisolviNumeroVidimatoPerEmissione,
    private readonly continuitaAttiva: ContinuitaAttivaService,
    private readonly statoEnte: StatoEnteLettore
  ) {}

  async execute(tenantId: string, numIscrSito?: string): Promise<EsitoEmissionePossibile> {
    let scortaRichiesta: boolean
    try {
      scortaRichiesta = (await this.sorgenteScorta.perTenant(tenantId)) !== null
    } catch (errore) {
      if (!(errore instanceof SedePrincipaleNonAttivaError)) throw errore
      // L'emissione sara' rifiutata: lo si dice subito, qualunque sia la scorta.
      return {
        possibile: false,
        motivo: errore.message,
        numeriDisponibili: 0,
        inEsaurimento: false,
        soglia: null,
        scortaRichiesta: true,
      }
    }
    const esito = await this.verifica(tenantId, numIscrSito)
    const periodo = await this.continuitaAttiva.perTenant(tenantId)
    if (!periodo) return { ...esito, scortaRichiesta }
    return {
      ...esito,
      scortaRichiesta,
      continuita: { vidimazioneNonRifornibile: await this.vidimazioneGiu() },
    }
  }

  /** `true` solo se lo stato letto dice NON_DISPONIBILE: stato sconosciuto o illeggibile non e' una prova. */
  private async vidimazioneGiu(): Promise<boolean> {
    try {
      const stati = await this.statoEnte.leggiTutti()
      return stati.VIDIMAZIONE_FORMULARI?.stato === 'NON_DISPONIBILE'
    } catch {
      return false
    }
  }

  private async verifica(
    tenantId: string,
    numIscrSito?: string
  ): Promise<Omit<EsitoEmissionePossibile, 'scortaRichiesta'>> {
    const unitaLocale = numIscrSito
      ? ((await this.unitaLocaleService.listForTenant(tenantId)).find(
          u => u.numIscrSito === numIscrSito
        ) ?? null)
      : await this.unitaLocaleService.getPrincipale(tenantId)

    if (!unitaLocale) {
      // `getPrincipale` torna null in DUE casi ben distinti, che non vanno
      // confusi in un unico messaggio: (a) il tenant non ha ALCUNA unità
      // locale RENTRI, oppure (b) ne ha una o più ma NESSUNA è marcata
      // "principale" (v. RentriUnitaLocaleService.getPrincipale). Dire
      // "nessuna unità locale configurata" nel caso (b) sarebbe falso e
      // manderebbe l'utente a ricreare una sede che esiste già.
      const numIscrSitoRichiesto = numIscrSito
      const esisteAlmenoUnaSede = numIscrSitoRichiesto
        ? false // già cercata per numIscrSito sopra: se non trovata, non esiste quella sede
        : (await this.unitaLocaleService.listForTenant(tenantId)).length > 0

      return {
        possibile: false,
        numeriDisponibili: 0,
        inEsaurimento: false,
        soglia: null,
        motivo: esisteAlmenoUnaSede
          ? 'Nessuna unità locale RENTRI è marcata come principale per questo tenant: impostane una come principale prima di poter emettere un formulario.'
          : 'Nessuna unità locale RENTRI configurata per questo tenant: configurala prima di poter emettere un formulario.',
      }
    }

    const numeriDisponibili = await this.scortaRepo.contaTotaleDisponibili(
      tenantId,
      unitaLocale.numIscrSito
    )

    const soglia = unitaLocale.dimensioneScortaDesiderata ?? null

    if (numeriDisponibili > 0) {
      return {
        possibile: true,
        numeriDisponibili,
        inEsaurimento: soglia !== null && numeriDisponibili < soglia,
        soglia,
      }
    }

    if (!unitaLocale.codiceBloccoPredefinito) {
      const cf = await risolviCfTenant(this.prisma, tenantId)
      const { risultati } = await this.vidimazioneClient.elencaBlocchi(
        cf,
        { numIscrSito: unitaLocale.numIscrSito, ancheDisattivi: false },
        tenantId
      )

      if (risultati.length === 0) {
        return {
          possibile: false,
          numeriDisponibili: 0,
          inEsaurimento: false,
          soglia,
          motivo:
            `Nessun blocco virtuale attivo per la sede "${unitaLocale.denominazione}": va creato sul ` +
            'portale RENTRI (Interoperabilità → Gestione blocchi virtuali dei FIR).',
        }
      }

      return {
        possibile: false,
        numeriDisponibili: 0,
        inEsaurimento: false,
        soglia,
        motivo:
          `Ci sono blocchi attivi per la sede "${unitaLocale.denominazione}" ma nessun numero è ancora ` +
          'stato vidimato: imposta un blocco predefinito e vidima un lotto dalla sezione Blocchi RENTRI.',
      }
    }

    return {
      possibile: false,
      numeriDisponibili: 0,
      inEsaurimento: false,
      soglia,
      motivo:
        `Nessun numero FIR vidimato disponibile per la sede "${unitaLocale.denominazione}": vidima un ` +
        'lotto dalla sezione Blocchi RENTRI, oppure attendi il rifornimento automatico.',
    }
  }
}
