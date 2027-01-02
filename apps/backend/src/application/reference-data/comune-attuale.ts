/** Comuni superati (`sostituitoDa`): regole comuni a chi risolve un comune o lo confronta. */
import type { Prisma } from '@prisma/client'

/** Codice da usare oggi per una riga del catalogo: quello del successore se è superata. */
export const codiceAttuale = (c: { code: string; sostituitoDa?: string | null }): string =>
  c.sostituitoDa ?? c.code

/** Con più righe per lo stesso nome vale quella attuale. */
export const PRIMA_GLI_ATTUALI = [
  { sostituitoDa: { sort: 'asc', nulls: 'first' } },
  { code: 'asc' },
] satisfies Prisma.IstatComuneOrderByWithRelationInput[]
