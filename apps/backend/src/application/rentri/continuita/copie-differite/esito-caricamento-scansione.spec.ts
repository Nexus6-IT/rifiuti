import { DomainException } from '../../../../domain/shared/domain-exception'
import { traduciErroreScansione } from './esito-caricamento-scansione'

describe('traduciErroreScansione', () => {
  it('un rifiuto di dominio o dell ente e definitivo, con il codice e un messaggio fisso', () => {
    const r = traduciErroreScansione(
      DomainException.businessRuleViolation('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE', 'cf 12345678903')
    )
    expect(r).toMatchObject({
      ok: false,
      codice: 'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
      definitivo: true,
    })
    expect((r as { messaggio: string }).messaggio).not.toContain('12345678903')
  })

  it.each([
    'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
    'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
    'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE',
    'COPIA_DIFFERITA_IN_CORSO',
  ])('%s si riprova', regola => {
    expect(
      traduciErroreScansione(DomainException.businessRuleViolation(regola, 'x'))
    ).toMatchObject({ ok: false, codice: regola, definitivo: false })
  })

  it('un guasto di rete o un errore qualunque si riprova e non porta il testo originale', () => {
    const r = traduciErroreScansione(
      Object.assign(new Error('file_content=JVBERi0x'), { status: 503 })
    )
    expect(r).toMatchObject({ ok: false, codice: 'RENTRI_HTTP_503', definitivo: false })
    expect(JSON.stringify(r)).not.toContain('JVBERi0x')
    expect(traduciErroreScansione(new Error('boom'))).toMatchObject({
      codice: 'ERRORE_IMPREVISTO',
      definitivo: false,
    })
  })
})
