/**
 * List FIRs Query Handler - CQRS Pattern
 * Business logic per listing FIR con pagination
 */

import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../../domain/fir/repositories/fir-repository.interface'
import { Result } from '../../../core/application/result'
import { ListFIRsQuery, PaginatedResult } from './list-firs.query'

export class ListFIRsQueryHandler {
  constructor(private readonly firRepository: IFIRRepository) {}

  async execute(query: ListFIRsQuery): Promise<Result<PaginatedResult<FIR>>> {
    // 1. Get all FIRs for tenant (with filters)
    // Solo la lista dell'interfaccia tollera un FIR non leggibile (segnalato a Bugsink dal
    // repository): il numero va nella risposta e la UI lo mostra.
    const nonLeggibili: string[] = []
    const allFirs = await this.firRepository.findByTenant(query.tenantId, query.filters, {
      onNonLeggibile: id => nonLeggibili.push(id),
    })

    const testo = query.filters?.cerca?.trim().toLowerCase()
    const trovati = testo ? allFirs.filter(fir => corrisponde(fir, testo)) : allFirs

    // 2. Apply pagination
    const page = query.pagination?.page || 1
    const limit = query.pagination?.limit || 10
    const offset = (page - 1) * limit

    const paginatedFirs = trovati.slice(offset, offset + limit)

    // 3. Calculate pagination metadata
    const total = trovati.length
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
