/**
 * Create FIR Use Case - Application Layer
 * Business logic orchestration
 */

import { HttpException } from '@nestjs/common'
import { FIR, TrattaTrasportoFIR } from '../../../domain/fir/aggregates/fir.aggregate'
import {
  IFIRRepository,
  OpzioniSalvataggioFir,
} from '../../../domain/fir/repositories/fir-repository.interface'
import { ICERRepository } from '../../../domain/cer/repositories/cer-repository.interface'
import { ProduttoreRepository } from '../../../domain/registry/repositories/produttore.repository'
import { TrasportatoreRepository } from '../../../domain/registry/repositories/trasportatore.repository'
import { DestinatarioRepository } from '../../../domain/registry/repositories/destinatario.repository'
import { Result } from '../../../core/application/result'
import {
  creazioneConcorrente,
  creazioneNonConfermata,
} from '../../billing/subscription-enforcement.service'
import {
  FirGiaGeneratoDalRitiroError,
  RitiroNonProgrammatoError,
  RitiroNonTrovatoError,
  SedeNonValidaPerRuoloError,
} from '../../../core/domain/errors'
import { CreateFIRCommand } from '../commands/create-fir.command'
import { IDatiViaggioFirRepository } from '../../rentri/dati-viaggio-fir.port'
import { colonneDatiViaggio, haDatiViaggio, targaAutomezzoDa } from '../dati-viaggio-input'
import { verificaCerPerFormulario } from '../verifica-cer-formulario'
import {
  snapshotProduttore,
  snapshotTrasportatore,
  snapshotDestinatario,
  snapshotTratta,
} from '../snapshot-parti'

/** Codici macchina dei fallimenti di `execute` (il generatore dai ritiri li legge, non il testo). */
export const CODICI_CREA_FIR = {
  CER_NON_VALIDO: 'CER_NON_VALIDO',
  SEDE_NON_VALIDA: 'SEDE_NON_VALIDA',
  ANAGRAFICA_MANCANTE: 'ANAGRAFICA_MANCANTE',
} as const

/**
 * 55P03 di una scrittura della creazione (riga del ritiro occupata): Prisma lo riporta in `meta`
 * per le query raw e solo nel testo per quelle dei modelli.
 */
function eAttesaDiLockScaduta(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown; meta?: { code?: unknown } }
  return (
    e.meta?.code === '55P03' ||
    (e.name === 'PrismaClientUnknownRequestError' && /\b55P03\b/.test(String(e.message)))
  )
}

export class CreateFIRUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly cerRepository: ICERRepository,
    private readonly produttoreRepository: ProduttoreRepository,
    private readonly trasportatoreRepository: TrasportatoreRepository,
    private readonly destinatarioRepository: DestinatarioRepository,
    /**
     * FIR in viaggio P2: salva i dati di quantita' e trasporto noti alla creazione. Facoltativo: chi crea
     * FIR senza passare dal form (generazione dai ritiri, test) non li ha.
     */
    private readonly datiViaggioRepository?: IDatiViaggioFirRepository
  ) {}

  /**
   * @param opzioni.primaDiScrivere controllo nella transaction che scrive il FIR (limite mensile del
   * piano). Lo passa solo chi e' soggetto al limite; il suo rifiuto risale al chiamante.
   */
  async execute(
    command: CreateFIRCommand,
    opzioni?: Pick<OpzioniSalvataggioFir, 'primaDiScrivere'>
  ): Promise<Result<FIR>> {
    // 1. Normalize + validate CER code. Il catalogo memorizza i codici nel
    //    formato canonico "NN NN NN" (con spazi, "*" per i pericolosi): si
    //    accetta anche l'input senza spazi (es. "200301") normalizzandolo.
    //    Verifica condivisa con la modifica della bozza.
    const cer = await verificaCerPerFormulario(this.cerRepository, command.rifiuto.cerCode)
    if (cer.isFailure) {
      return Result.fail<FIR>(cer.error, cer.code)
    }
    // Il cerCode normalizzato sovrascrive il valore originale (normalizzato a
    // "NN NN NN" / "NN NN NN*"). Gli altri campi del rifiuto passano invariati.
    const rifiuto = { ...command.rifiuto, cerCode: cer.value }

    // 2. Validate the three parties are provided
    if (!command.produttoreId || !command.trasportatoreId || !command.destinatarioId) {
      return Result.fail<FIR>(
        'Produttore, Trasportatore and Destinatario are required',
        CODICI_CREA_FIR.ANAGRAFICA_MANCANTE
      )
    }

    // 3. Load the three parties from the registry. A FIR is a legal document:
    //    the anagrafica must be captured as an immutable SNAPSHOT at creation
    //    time, not referenced live. Missing registry records → cannot produce a
    //    valid FIR.
    // F2-10 D9: la sede indicata deve essere attiva e della ditta del ruolo (altrimenti 400); senza
    // sede nel DTO vale la predefinita del ruolo, come prima della migration.
    let produttore
    let destinatario
    try {
      produttore = command.produttoreSedeId
        ? await this.produttoreRepository.findById(command.produttoreId, {
            sedeId: command.produttoreSedeId,
          })
        : await this.produttoreRepository.findById(command.produttoreId)
      if (!produttore) {
        return Result.fail<FIR>(
          `Produttore not found: ${command.produttoreId}`,
          CODICI_CREA_FIR.ANAGRAFICA_MANCANTE
        )
      }
    } catch (error) {
      if (error instanceof SedeNonValidaPerRuoloError) {
        return Result.fail<FIR>(error.message, CODICI_CREA_FIR.SEDE_NON_VALIDA)
      }
      throw error
    }

    const trasportatore = await this.trasportatoreRepository.findById(command.trasportatoreId)
    if (!trasportatore) {
      return Result.fail<FIR>(
        `Trasportatore not found: ${command.trasportatoreId}`,
        CODICI_CREA_FIR.ANAGRAFICA_MANCANTE
      )
    }

    try {
      destinatario = command.destinatarioSedeId
        ? await this.destinatarioRepository.findById(command.destinatarioId, {
            sedeId: command.destinatarioSedeId,
          })
        : await this.destinatarioRepository.findById(command.destinatarioId)
      if (!destinatario) {
        return Result.fail<FIR>(
          `Destinatario not found: ${command.destinatarioId}`,
          CODICI_CREA_FIR.ANAGRAFICA_MANCANTE
        )
      }
    } catch (error) {
      if (error instanceof SedeNonValidaPerRuoloError) {
        return Result.fail<FIR>(error.message, CODICI_CREA_FIR.SEDE_NON_VALIDA)
      }
      throw error
    }

    // 3b. Load the additional carriers (intermodal legs) from the registry, with
    //     the same tenant scoping as the principal carrier. Each one becomes an
    //     immutable anagrafica SNAPSHOT frozen on the FIR.
    const trasportatoriAggiuntivi: TrattaTrasportoFIR[] = []
    for (const tratta of command.trasportatoriAggiuntivi ?? []) {
      const carrier = await this.trasportatoreRepository.findById(tratta.trasportatoreId)
      if (!carrier) {
        return Result.fail<FIR>(
          `Trasportatore not found: ${tratta.trasportatoreId}`,
          CODICI_CREA_FIR.ANAGRAFICA_MANCANTE
        )
      }
      trasportatoriAggiuntivi.push(snapshotTratta(carrier, tratta.ordine, tratta.tipoTratta))
    }

    // 4. Create FIR aggregate with the frozen anagrafica snapshots
    try {
      const fir = FIR.create({
        produttoreId: command.produttoreId,
        rifiuto,
        trasportatoreId: command.trasportatoreId,
        destinatarioId: command.destinatarioId,
        tenantId: command.tenantId,
        creatoDaUserId: command.userId,
        produttore: snapshotProduttore(produttore),
        trasportatore: this.snapshotConTarga(
          snapshotTrasportatore(trasportatore),
          targaAutomezzoDa(command.datiViaggio)
        ),
        destinatario: snapshotDestinatario(destinatario),
        trasportatoriAggiuntivi,
        annotazioni: command.annotazioni,
        provenienza: command.provenienza,
        tipoTrattaPrincipale: command.tipoTrattaPrincipale,
        ritiroId: command.ritiroId,
        trasbordoOrigine: command.trasbordoOrigine,
      })

      // 5. Persist FIR
      let salvato = fir
      try {
        await this.firRepository.save(fir, opzioni)
      } catch (error) {
        // Solo con il controllo del limite (lock a tempo) si parla di attesa e di scadenza.
        if (!opzioni?.primaDiScrivere) throw error
        if (eAttesaDiLockScaduta(error)) throw creazioneConcorrente()
        if ((error as { code?: unknown }).code !== 'P2028') throw error
        salvato = await this.rileggiDopoScadenza(fir)
      }

      // 5b. FIR in viaggio P2: dati di quantita' e trasporto noti (colonne fuori dall'aggregate).
      if (this.datiViaggioRepository && haDatiViaggio(command.datiViaggio) && command.tenantId) {
        const colonne = colonneDatiViaggio(command.datiViaggio)
        await this.datiViaggioRepository.salvaDatiPartenza(command.tenantId, salvato.id, colonne)
        salvato.impostaDatiViaggio({
          verificatoInPartenza: colonne.verificatoInPartenza ?? null,
          rinfusa: colonne.rinfusa ?? null,
          conducenteNome: colonne.conducenteNome ?? null,
          conducenteCognome: colonne.conducenteCognome ?? null,
          targaRimorchio: colonne.targaRimorchio ?? null,
          percorso: colonne.percorso ?? null,
          dichiarato: null,
        })
      }

      // 6. Return success
      return Result.ok<FIR>(salvato)
    } catch (error) {
      // Errori della generazione da ritiro: il chiamante (serie) li distingue per tipo.
      if (
        error instanceof RitiroNonProgrammatoError ||
        error instanceof FirGiaGeneratoDalRitiroError ||
        error instanceof RitiroNonTrovatoError ||
        // Limite di piano (403) e attesa del turno (409) di `primaDiScrivere`: restano tali.
        error instanceof HttpException
      ) {
        throw error
      }
      return Result.fail<FIR>(`Failed to create FIR: ${error.message}`)
    }
  }

  /**
   * P2028 non dice se il commit e' arrivato al database: si rilegge il FIR, fuori dalla
   * transaction. Presente (e della stessa azienda) = creazione riuscita.
   */
  private async rileggiDopoScadenza(fir: FIR): Promise<FIR> {
    let letto: FIR | null
    try {
      letto = await this.firRepository.findById(fir.id)
    } catch {
      throw creazioneNonConfermata()
    }
    // Assente ora non prova che il commit non arrivi fra un istante: si invita a controllare.
    if (letto?.tenantId !== fir.tenantId) throw creazioneNonConfermata()
    return letto
  }

  /** Targa dell'automezzo nello snapshot del trasportatore: `undefined` = nessuna indicazione. */
  private snapshotConTarga(
    parte: ReturnType<typeof snapshotTrasportatore>,
    targa: string | null | undefined
  ): ReturnType<typeof snapshotTrasportatore> {
    return targa ? { ...parte, targaVeicolo: targa } : parte
  }
}
