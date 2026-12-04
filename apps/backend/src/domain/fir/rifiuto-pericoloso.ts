/**
 * Un FIR e' «con rifiuti pericolosi» se il codice EER porta l'asterisco (catalogo: `15 01 10*`) o se sono indicate
 * caratteristiche di pericolo HP (campo 2 del FIR). Basta uno dei due: l'obbligo di trasmettere i dati all'ente
 * (D.M. 59/2023) riguarda i formulari dei rifiuti pericolosi, e un'HP indicata su un codice senza asterisco e' comunque
 * un segnale da non ignorare. Funzione pura: nessun accesso a database.
 */
export function rifiutoPericoloso(rifiuto: {
  cerCode: string
  caratteristichePericolo?: string | null
}): boolean {
  if (rifiuto.cerCode.trim().endsWith('*')) return true
  const hp = (rifiuto.caratteristichePericolo ?? '')
    .split(/[,;\s]+/)
    .map(v => v.trim())
    .filter(v => v !== '')
  return hp.length > 0
}
