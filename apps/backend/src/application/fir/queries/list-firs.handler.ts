/**
 * List FIRs Query Handler - CQRS Pattern
 * Business logic per listing FIR con pagination
 */

import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../../domain/fir/repositories/fir-repository.interface'
import { Result } from '../../../core/application/result'
import { ListFIRsQuery, PaginatedResult } from './list-firs.query'

/**
 * Tetto di `limit`: l'esportazione dell'interfaccia chiede l'elenco intero in una richiesta con
 * questo valore e controlla `total`. Sopra il tetto la richiesta si riduce, senza errore.
 */
const LIMITE_MASSIMO_ELENCO_FIR = 100_000

export class ListFIRsQueryHandler {
  constructor(private readonly firRepository: IFIRRepository) {}

  async execute(query: ListFIRsQuery): Promise<Result<PaginatedResult<FIR>>> {
    // 1. Tutti i FIR dell'azienda (filtrati nel database), senza relazioni: la ricerca e la
    // leggibilita' si decidono in memoria, sul FIR ricostruito.
    // Solo la lista dell'interfaccia tollera un FIR non leggibile (segnalato a Bugsink dal
    // repository): il numero va nella risposta e la UI lo mostra.
    const nonLeggibili: string[] = []
    const allFirs = await this.firRepository.findByTenant(query.tenantId, query.filters, {
      onNonLeggibile: id => nonLeggibili.push(id),
      senzaRelazioni: true,
    })

    const testo = query.filters?.cerca?.trim().toLowerCase()
    const trovati = testo ? allFirs.filter(fir => corrisponde(fir, testo)) : allFirs

    // 2. Apply pagination
    const page = Math.max(query.pagination?.page || 1, 1)
    const limit = Math.min(Math.max(query.pagination?.limit || 10, 1), LIMITE_MASSIMO_ELENCO_FIR)
    const offset = (page - 1) * limit

    // Le relazioni si caricano solo per la pagina, nell'ordine dell'elenco.
    const idPagina = trovati.slice(offset, offset + limit).map(fir => fir.id)
    const completi = await this.firRepository.findByIds(idPagina, query.tenantId, {
      onNonLeggibile: id => nonLeggibili.push(id),
    })
    const perId = new Map(completi.map(fir => [fir.id, fir]))
    const paginatedFirs = idPagina.flatMap(id => perId.get(id) ?? [])

    // 3. Calculate pagination metadata
    // Le due letture non sono atomiche: un FIR della pagina cancellato nel mezzo non c'e' piu',
    // e non va contato (l'esportazione lo scambierebbe per un elenco troncato).
    const total = trovati.length - (idPagina.length - paginatedFirs.length)
    const totalPages = Math.ceil(total / limit)

    const result: PaginatedResult<FIR> = {
      items: paginatedFirs,
      total,
      page,
      limit,
      totalPages,
      nonLeggibili: nonLeggibili.length,
    }

    return Result.ok(result)
  }
}

/** Gli stessi campi dell'etichetta con cui l'interfaccia mostra il formulario nei selettori. */
function corrisponde(fir: FIR, testo: string): boolean {
  // Il CER si scrive con o senza spazi ("15 01 01" o "150101").
  const senzaSpazi = (valore: string) => valore.replace(/\s/g, '')
  if (senzaSpazi(fir.rifiuto.cerCode).includes(senzaSpazi(testo))) return true
  return [
    fir.numeroProgressivo ?? `bozza ${fir.id.slice(0, 8)}`,
    fir.rentriNumeroFir,
    fir.produttore?.ragioneSociale,
    fir.destinatario?.ragioneSociale,
  ].some(campo => campo?.toLowerCase().includes(testo))
}
