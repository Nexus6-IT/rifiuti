import { deflateSync } from 'zlib'
import { expect, test } from '@playwright/test'
import { testoPdf } from '../../utils/pdf'

/** PDF minimo con un font Type0: `unicode` e` la voce ToUnicode di ciascun glifo, da 0 in poi. */
function pdfCon(unicode: string[], glifi: number[]): Buffer {
  const esa = (n: number) => n.toString(16).padStart(4, '0')
  const flusso = (id: number, testo: string) => {
    const dati = deflateSync(Buffer.from(testo, 'latin1')).toString('latin1')
    return `${id} 0 obj\n<<\n/Length ${dati.length}\n/Filter /FlateDecode\n>>\nstream\n${dati}\nendstream\nendobj\n`
  }
  return Buffer.from(
    '%PDF-1.3\n' +
      '1 0 obj\n<<\n/Font <<\n/F1 2 0 R\n>>\n>>\nendobj\n' +
      '2 0 obj\n<<\n/Type /Font\n/ToUnicode 3 0 R\n>>\nendobj\n' +
      flusso(
        3,
        `1 beginbfrange\n<0000> <${esa(unicode.length - 1)}> [${unicode.map(u => `<${u}>`).join(' ')}]\nendbfrange`
      ) +
      flusso(4, `BT\n/F1 9 Tf\n[<${glifi.map(esa).join('')}> 0] TJ\nET`),
    'latin1'
  )
}

test.describe('testoPdf', () => {
  test('una legatura (piu` caratteri per un glifo) non sposta le lettere che seguono', () => {
    // Glifi: 0 vuoto, 1 legatura «fi» scritta da pdfkit come `<0066 0069>`, 2 «A», 3 «N».
    const pdf = pdfCon(['0000', '0066 0069', '0041', '004e'], [1, 2, 3])
    expect(testoPdf(pdf)).toBe('fiAN')
  })

  test('un glifo senza testo tiene il suo posto', () => {
    expect(testoPdf(pdfCon(['0000', '', '0041', '004e'], [2, 3]))).toBe('AN')
  })
})
