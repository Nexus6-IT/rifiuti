/**
 * Nome di un comune in forma confrontabile: minuscole, senza accenti ne' apostrofi, trattini come spazi,
 * spazi singoli. Cosi' «Citta' di Castello», «CITTÀ DI CASTELLO» e «Sant’Agata  di Puglia» trovano il
 * comune del catalogo ISTAT.
 */
export function normalizzaComune(nome: string): string {
  return nome
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // accenti
    .replace(/['`\u2018\u2019\u00b4]/g, '') // apostrofi, anche tipografici
    .replace(/[-\u2010-\u2015]/g, ' ') // trattini
    .replace(/\s+/g, ' ')
    .trim()
}
