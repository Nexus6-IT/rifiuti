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

  it.each([
    'COPIA_CARTACEA_RIFIUTATA_DALL_ENTE',
    'COPIA_CARTACEA_NON_CONSENTITA',
    'QUALUNQUE_ALTRA_REGOLA',
    'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA',
    'COPIA_CARTACEA_ESITO_ILLEGGIBILE',
    'COPIA_CARTACEA_ELENCO_NON_LEGGIBILE',
    'COPIA_DIFFERITA_IN_CORSO',
  ])('%s: il messaggio si legge senza codici', regola => {
    const r = traduciErroreScansione(DomainException.businessRuleViolation(regola, 'x'))
    expect((r as { messaggio: string }).messaggio).not.toMatch(/[A-Z]+_[A-Z_]+/)
  })

  it('il rifiuto dell’ente e quello dell’unità locale dicono che cosa controllare', () => {
    const testo = (regola: string) =>
      (
        traduciErroreScansione(DomainException.businessRuleViolation(regola, 'x')) as {
          messaggio: string
        }
      ).messaggio
    expect(testo('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')).toContain('ha rifiutato la scansione')
    expect(testo('COPIA_CARTACEA_NON_CONSENTITA')).toContain('unità locale')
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

  it('il ripiego dice che il pulsante ripete l’invio', () => {
    const esito = traduciErroreScansione(DomainException.businessRuleViolation('MAI_VISTA', 'x'))

    expect(esito).toMatchObject({ definitivo: true })
    expect((esito as { messaggio: string }).messaggio).toContain('ripete l’invio')
  })
})
