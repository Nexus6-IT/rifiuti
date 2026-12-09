/**
 * Il contratto ammette separatori fra le tre parti del numero FIR (spazi, trattini, barre,
 * underscore) e l'ente puo' riscriverlo: due scritture della STESSA vidimazione non sono numeri
 * diversi. Unica definizione, condivisa da sync, trasbordo, scorta e aggancio.
 */
export function stessoNumeroFir(a: string, b: string): boolean {
  const normalizza = (n: string): string => n.replace(/[\s\-/_]/g, '').toUpperCase()
  return normalizza(a) === normalizza(b)
}
