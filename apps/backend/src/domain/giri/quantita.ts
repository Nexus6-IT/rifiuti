/** Al grammo: toglie il rumore della virgola mobile da conversioni e somme. */
export const arrotondaKg = (kg: number): number => Math.round(kg * 1000) / 1000

/** Quantità in chili; null se l'unità non è di massa (litri, metri cubi...). */
export function quantitaInKg(quantita: number, unita: string): number | null {
  switch (unita.trim().toUpperCase()) {
    case 'KG':
      return quantita
    case 'T':
      return arrotondaKg(quantita * 1000)
    default:
      return null
  }
}

/** Regola semplice dichiarata nel design: è ADR il ritiro di un rifiuto pericoloso (CER con asterisco). */
export function eRitiroAdr(cerCode: string): boolean {
  return cerCode.trim().endsWith('*')
}
