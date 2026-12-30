/**
 * Controllo statico: all'apertura `p-dialog` mette da sé il focus sul primo campo, con un timer
 * che corre contro il nostro `(onShow)`. Un dialog che sceglie il campo iniziale deve quindi
 * dichiarare `[focusOnShow]="false"`. Nei test di comportamento il difetto non si vede, perché
 * `src/test-pulizia.spec.ts` anticipa il focus di PrimeNG.
 */
const APERTURA_DIALOG = /<p-dialog(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/g
const GESTORE_ON_SHOW = /\(onShow\)="(\w+)\(/

/**
 * Unica eccezione: con lo strumento il campo del peso non c'è e il focus iniziale lo sceglie
 * PrimeNG; a mano è spento (verificato in seconda-pesata-dialog.component.spec.ts).
 */
const ECCEZIONI: Record<string, string> = {
  'seconda-pesata-dialog.component.ts': `[focusOnShow]="sorgente() === 'STRUMENTO'"`,
}

/** Corpo del metodo `nome`, fino alla parentesi graffa che lo chiude allo stesso rientro. */
function corpoMetodo(testo: string, nome: string): string {
  const m = new RegExp(`\\n( *)(?:\\w+ )*${nome}\\([^\\n]*\\{\\n([\\s\\S]*?)\\n\\1\\}`).exec(testo)
  return m?.[2] ?? ''
}

describe('focus iniziale dei dialog', () => {
  it('un dialog che mette il focus in (onShow) spegne quello di PrimeNG', async () => {
    const risposta = await fetch('/guida-sorgenti.json')
    const sorgenti = Object.entries((await risposta.json()) as Record<string, string>)
    const problemi: string[] = []
    let controllati = 0
    for (const [file, testo] of sorgenti) {
      for (const [tag] of testo.matchAll(APERTURA_DIALOG)) {
        const gestore = GESTORE_ON_SHOW.exec(tag)?.[1]
        if (!gestore || !/focus\(|focalizza/i.test(corpoMetodo(testo, gestore))) continue
        controllati++
        const atteso = ECCEZIONI[file.split('/').pop()!] ?? '[focusOnShow]="false"'
        if (!tag.includes(atteso)) problemi.push(file)
      }
    }
    expect(controllati).toBeGreaterThan(5)
    expect(problemi).toEqual([])
  }, 60_000)
})
