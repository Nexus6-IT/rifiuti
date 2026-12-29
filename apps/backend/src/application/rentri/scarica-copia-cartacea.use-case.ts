import { Injectable } from '@nestjs/common'
import { DIMENSIONE_MASSIMA_COPIA_CARTACEA, nomeFileSicuro } from './copia-cartacea-condizioni'
import { riconosciTipoFile } from '../../domain/pese/allegato-pesa'
import { DomainException } from '../../domain/shared/domain-exception'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import {
  RentriCopieClient,
  type DownloadableModel,
} from '../../infrastructure/rentri/rentri-copie.client'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import {
  ICopieCartaceeRentriRepository,
  MimeCopiaCartacea,
  eEsitoIncerto,
} from './copie-cartacee-rentri.port'
import { codiceFiscaleDaInterrogare } from './soggetto-tenant-rentri'

export interface DocumentoCopiaCartacea {
  nomeFile: string
  /** Tipo riconosciuto dai primi byte del file, non quello dichiarato dall'ente. */
  mime: MimeCopiaCartacea
  contenuto: Buffer
}

/**
 * Il documento di una copia cartacea (FIR in viaggio, P11), scaricato dall'ente a ogni richiesta dell'utente (non si
 * conserva in locale). Il contenuto si controlla: dimensione entro 5 MB e tipo dai primi byte (PDF/JPG/PNG), cosi' chi
 * lo riceve non puo' ricevere altro con il nome o il tipo dichiarato dall'ente.
 */
@Injectable()
export class ScaricaCopiaCartaceaUseCase {
  constructor(
    private readonly copieClient: RentriCopieClient,
    private readonly copie: ICopieCartaceeRentriRepository,
    private readonly moduli: ModuliAttiviService,
    private readonly prisma: PrismaService,
    private readonly unitaLocale: RentriUnitaLocaleService
  ) {}

  /**
   * Il documento di una copia che l'ente ha per la nostra unita' locale e che non abbiamo registrata: serve all'utente
   * per dire se e' la sua. L'ente risponde solo per le copie caricate da quella unita' locale.
   */
  async daRiconoscere(tenantId: string, identificativo: string): Promise<DocumentoCopiaCartacea> {
    await this.verificaModulo(tenantId)
    const sede = await this.unitaLocale.getPrincipale(tenantId)
    if (!sede) {
      throw DomainException.businessRuleViolation(
        'UNITA_LOCALE_MANCANTE',
        'Configura prima la tua unità locale RENTRI: la copia si chiede a nome di un’unità locale del trasportatore.'
      )
    }
    return await this.controlla(
      async () =>
        await this.copieClient.documentoCopiaCartaceaCaricata(
          sede.numIscrSito,
          encodeURIComponent(identificativo),
          tenantId
        ),
      null
    )
  }

  async execute(tenantId: string, copiaId: string): Promise<DocumentoCopiaCartacea> {
    const copia = await this.copie.trova(tenantId, copiaId)
    if (!copia) throw DomainException.notFound('Copia cartacea', copiaId)
    if (eEsitoIncerto(copia)) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_NON_DISPONIBILE',
        "L'ente non ha ancora confermato il caricamento di questa copia: non c'è ancora un documento da scaricare."
      )
    }
    await this.verificaModulo(tenantId)
    return await this.controlla(async () => {
      if (copia.verso === 'CARICATA') {
        if (!copia.numIscrSito) {
          throw DomainException.businessRuleViolation(
            'COPIA_CARTACEA_NON_DISPONIBILE',
            'Manca l’unità locale con cui la copia è stata caricata: non si può chiederla all’ente.'
          )
        }
        return await this.copieClient.documentoCopiaCartaceaCaricata(
          copia.numIscrSito,
          copia.identificativoEnte,
          tenantId
        )
      }
      const cf = await codiceFiscaleDaInterrogare(this.prisma, tenantId)
      if (!cf) {
        throw DomainException.businessRuleViolation(
          'CODICE_FISCALE_MANCANTE',
          "Mancano il codice fiscale e la partita IVA dell'azienda: il documento si chiede a nome del soggetto."
        )
      }
      return await this.copieClient.documentoCopiaCartaceaPerSoggetto(
        cf,
        copia.identificativoEnte,
        tenantId
      )
    }, copia.nomeFile)
  }

  private async verificaModulo(tenantId: string): Promise<void> {
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: il documento non può essere scaricato."
      )
    }
  }

  /** Chiede il documento e ne controlla dimensione e tipo prima di consegnarlo. */
  private async controlla(
    chiedi: () => Promise<DownloadableModel | null>,
    nomeFile: string | null
  ): Promise<DocumentoCopiaCartacea> {
    let scaricato: DownloadableModel | null
    try {
      scaricato = await chiedi()
    } catch (errore) {
      if (errore instanceof DomainException) throw errore
      const status = (errore as { status?: unknown } | null)?.status
      if (status === 403 || status === 404) {
        throw DomainException.businessRuleViolation(
          'COPIA_CARTACEA_NON_DISPONIBILE',
          "L'ente non ha più il documento di questa copia."
        )
      }
      throw errore
    }
    if (!scaricato?.content) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_NON_DISPONIBILE',
        "L'ente non ha restituito il documento di questa copia."
      )
    }
    if (scaricato.content.length > Math.ceil((DIMENSIONE_MASSIMA_COPIA_CARTACEA * 4) / 3) + 4) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_DOCUMENTO_NON_VALIDO',
        "Il documento restituito dall'ente supera i 5 MB: non si scarica."
      )
    }
    const contenuto = Buffer.from(scaricato.content, 'base64')
    const mime = riconosciTipoFile(contenuto)
    if (contenuto.length === 0 || contenuto.length > DIMENSIONE_MASSIMA_COPIA_CARTACEA || !mime) {
      throw DomainException.businessRuleViolation(
        'COPIA_CARTACEA_DOCUMENTO_NON_VALIDO',
        "Il documento restituito dall'ente non è un PDF, JPG o PNG valido: non si scarica."
      )
    }
    return {
      nomeFile: nomeFileSicuro(scaricato.nome_file || nomeFile, mime),
      mime,
      contenuto,
    }
  }
}
