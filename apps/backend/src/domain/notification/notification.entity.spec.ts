import { NotificationType as TipoPrisma } from '@prisma/client'
import { Notification, NotificationType } from './notification.entity'

describe('Notification: tipo di dominio', () => {
  it("coincide con l'enum Prisma (un tipo nuovo nello schema non richiede modifiche qui)", () => {
    // Fallisce a compile time se i due tipi divergono, in un verso o nell'altro.
    const daPrisma: NotificationType = 'CONSERVAZIONE_IN_SCADENZA' as TipoPrisma
    const versoPrisma: TipoPrisma = 'COPIE_RENTRI_DA_GESTIRE' as NotificationType
    const n = Notification.create({
      id: '1',
      tenantId: 't',
      userId: 'u',
      type: daPrisma,
      title: 'T',
      message: 'M',
      severity: 'INFO',
    })
    expect(n.getType()).toBe('CONSERVAZIONE_IN_SCADENZA')
    expect(versoPrisma).toBe('COPIE_RENTRI_DA_GESTIRE')
  })
})
