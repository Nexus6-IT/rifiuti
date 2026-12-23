/**
 * NotificationEscalationService — RLS pezzo 2b: la scansione delle notifiche non lette di
 * tutte le aziende passa dal client di sistema, ogni escalation gira nel contesto della
 * sua azienda.
 */

import { Test } from '@nestjs/testing'
import {
  NotificationEscalationService,
  tipiEsclusiDallEscalation,
} from './notification-escalation.service'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { EmailService } from '../../infrastructure/email/email.service'
import { LoggerService } from '../../core/logger/logger.service'
import { TenantContext } from '../../core/context/tenant-context'

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }))

const logger = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}

function notifica(id: string, tenantId: string, severity: 'WARNING' | 'ERROR') {
  return {
    id,
    title: `Titolo ${id}`,
    message: 'messaggio',
    severity,
    actionUrl: null,
    createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
    user: { firstName: 'Op', lastName: 'Eratore', email: `op@${tenantId}.it` },
    tenant: {
      id: tenantId,
      users: [
        { id: `adm-${tenantId}`, firstName: 'Ad', lastName: 'Min', email: `a@${tenantId}.it` },
      ],
    },
  }
}

async function costruisci() {
  const prisma = {
    notification: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
  }
  const sistema = { notification: { findMany: jest.fn().mockResolvedValue([]) } }
  const modulo = await Test.createTestingModule({
    providers: [
      NotificationEscalationService,
      { provide: PrismaService, useValue: prisma },
      { provide: PrismaSistemaService, useValue: sistema },
      { provide: EmailService, useValue: { sendEmail: jest.fn().mockResolvedValue(undefined) } },
      { provide: LoggerService, useValue: logger },
    ],
  }).compile()
  return { service: modulo.get(NotificationEscalationService), prisma, sistema }
}

describe('NotificationEscalationService — client di sistema e contesto per azienda', () => {
  beforeEach(() => jest.clearAllMocks())

  it('checkEscalations: elenco delle notifiche di tutte le aziende dal client di sistema', async () => {
    const { service, sistema } = await costruisci()

    await service.checkEscalations()

    // una scansione per i WARNING e una per gli ERROR
    expect(sistema.notification.findMany).toHaveBeenCalledTimes(2)
  })

  it('checkEscalations: lavoro di ogni azienda nel suo contesto', async () => {
    const { service, prisma, sistema } = await costruisci()
    sistema.notification.findMany.mockImplementation(
      async (args: { where: { severity: string } }) =>
        args.where.severity === 'WARNING'
          ? [notifica('n1', 't1', 'WARNING')]
          : [notifica('n2', 't2', 'ERROR')]
    )
    const flag: Array<string | null> = []
    const creazioni: Array<string | null> = []
    prisma.notification.findFirst.mockImplementation(async () => {
      flag.push(TenantContext.getStoreTenantId())
      return null
    })
    prisma.notification.create.mockImplementation(async () => {
      creazioni.push(TenantContext.getStoreTenantId())
      return {}
    })

    await service.checkEscalations()

    expect(flag).toEqual(['t1', 't2'])
    expect(creazioni).toEqual(['t1', 't2'])
  })

  it('checkEscalations: gli avvisi della conservazione (gia indirizzati agli ADMIN) restano fuori dall escalation email', async () => {
    const { service, sistema } = await costruisci()

    await service.checkEscalations()

    for (const [args] of sistema.notification.findMany.mock.calls) {
      expect(args.where.type).toEqual({
        notIn: ['CONSERVAZIONE_VERSAMENTO_FALLITO', 'CONSERVAZIONE_IN_SCADENZA'],
      })
    }
    expect(sistema.notification.findMany).toHaveBeenCalledTimes(2)
  })

  describe('avviso del disservizio RENTRI (RENTRI_AVVISI_EMAIL_ATTIVI)', () => {
    const originale = process.env.RENTRI_AVVISI_EMAIL_ATTIVI
    afterEach(() => {
      if (originale === undefined) delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
      else process.env.RENTRI_AVVISI_EMAIL_ATTIVI = originale
    })

    it('flag spento: l escalation e quella di sempre (il tipo RENTRI si reinoltra)', async () => {
      delete process.env.RENTRI_AVVISI_EMAIL_ATTIVI
      const { service, sistema } = await costruisci()
      await service.checkEscalations()
      for (const [args] of sistema.notification.findMany.mock.calls) {
        expect(args.where.type.notIn).not.toContain('RENTRI_ENTE_NON_DISPONIBILE')
      }
    })

    it('flag spento con un valore diverso da true (TRUE, 1): resta spento', async () => {
      for (const v of ['TRUE', '1', 'yes', ' true']) {
        process.env.RENTRI_AVVISI_EMAIL_ATTIVI = v
        expect(tipiEsclusiDallEscalation()).not.toContain('RENTRI_ENTE_NON_DISPONIBILE')
      }
    })

    it('flag acceso: RENTRI_ENTE_NON_DISPONIBILE si aggiunge ai tipi esclusi, senza togliere la conservazione', async () => {
      process.env.RENTRI_AVVISI_EMAIL_ATTIVI = 'true'
      const { service, sistema } = await costruisci()
      await service.checkEscalations()
      expect(sistema.notification.findMany).toHaveBeenCalledTimes(2)
      for (const [args] of sistema.notification.findMany.mock.calls) {
        expect(args.where.type).toEqual({
          notIn: [
            'CONSERVAZIONE_VERSAMENTO_FALLITO',
            'CONSERVAZIONE_IN_SCADENZA',
            'RENTRI_ENTE_NON_DISPONIBILE',
          ],
        })
      }
    })
  })
})
