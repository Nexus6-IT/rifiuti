/**
 * Osservazione del login SAML: registra che cosa verrebbe rifiutato, senza cambiare l'esito.
 * Le asserzioni passano dal parser vero di passport-saml, cosi' la forma letta e' quella di produzione.
 */
import { Logger } from '@nestjs/common'
import { SAML } from 'passport-saml'
import { SpidStrategy } from './spid.strategy'
import { createPrismaMock, MockPrisma } from '../../../test/utils/prisma-mock'
import { createConfigServiceMock } from '../../../test/utils/config-service-mock.factory'
import { createMockUser, VALID_FISCAL_CODES } from '../../../test/utils/test-fixtures.factory'

const ENTITY_ID = 'https://test-wasteflow.example.com'
const ADESSO = new Date('2026-12-29T10:00:00.000Z')
const EMAIL = 'mario.rossi@example.com'
const KEYCLOAK_ID = '11111111-2222-4333-8444-555555555555'
const ALTRO_KEYCLOAK_ID = '99999999-2222-4333-8444-555555555555'

const fra = (secondi: number) => new Date(ADESSO.getTime() + secondi * 1000).toISOString()

interface OpzioniAsserzione {
  condizioni?: string
  notBefore?: string
  notOnOrAfter?: string
  soggettoNotOnOrAfter?: string
  destinatari?: string[]
  attributi?: Record<string, string>
}

function xmlAsserzione(o: OpzioniAsserzione = {}): string {
  const audience = (o.destinatari ?? [ENTITY_ID])
    .map(d => `<saml:Audience>${d}</saml:Audience>`)
    .join('')
  const condizioni =
    o.condizioni ??
    `<saml:Conditions NotBefore="${o.notBefore ?? fra(-2)}" NotOnOrAfter="${o.notOnOrAfter ?? fra(58)}">` +
      `<saml:AudienceRestriction>${audience}</saml:AudienceRestriction></saml:Conditions>`
  const attributi = Object.entries({
    fiscalCode: VALID_FISCAL_CODES.MARIO_ROSSI,
    email: EMAIL,
    ...o.attributi,
  })
    .map(
      ([nome, valore]) =>
        `<saml:Attribute Name="${nome}"><saml:AttributeValue>${valore}</saml:AttributeValue></saml:Attribute>`
    )
    .join('')
  return (
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="ID_1" IssueInstant="${fra(0)}" Version="2.0">` +
    `<saml:Issuer>https://idp.example.com/realms/prova</saml:Issuer>` +
    `<saml:Subject><saml:NameID>G-transient</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData NotOnOrAfter="${o.soggettoNotOnOrAfter ?? fra(58)}"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    condizioni +
    `<saml:AttributeStatement>${attributi}</saml:AttributeStatement></saml:Assertion>`
  )
}

/** Profilo come lo costruisce passport-saml, dopo il controllo della firma. */
async function leggi(xml: string, controlli: Record<string, unknown> = {}): Promise<any> {
  const saml = new SAML({
    cert: 'non-usato',
    issuer: ENTITY_ID,
    callbackUrl: 'http://localhost/callback',
    acceptedClockSkewMs: -1,
    ...controlli,
  } as any)
  return (await (saml as any).processValidlySignedAssertionAsync(xml, xml, null)).profile
}

/** I controlli che un domani si accenderebbero in passport-saml. */
const CONTROLLI_ACCESI = { acceptedClockSkewMs: 5 * 60 * 1000, audience: ENTITY_ID }

describe('SpidStrategy, osservazione del login', () => {
  let prisma: MockPrisma
  let strategy: SpidStrategy
  let config: ReturnType<typeof createConfigServiceMock>
  let warn: jest.SpyInstance
  let log: jest.SpyInstance

  const righe = (evento: string) =>
    [...warn.mock.calls, ...log.mock.calls]
      .map(([riga]) => JSON.parse(riga as string))
      .filter(r => r.evento === evento)
  const asserzione = () => righe('saml_osservazione_asserzione')

  beforeEach(() => {
    jest.useFakeTimers({ now: ADESSO, doNotFake: ['nextTick', 'setImmediate'] })
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation()
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation()
    prisma = createPrismaMock()
    prisma.user.findMany.mockResolvedValue([
      createMockUser({ id: 'utente-interno', keycloakId: KEYCLOAK_ID }),
    ] as any)
    config = createConfigServiceMock()
    strategy = new SpidStrategy(config, prisma as any)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const accede = async (profilo: any) =>
    expect(await strategy.validate(profilo)).toMatchObject({ id: 'utente-interno', email: EMAIL })

  describe('scadenza e destinatario', () => {
    it('asserzione valida: il login passa e non registra nulla', async () => {
      const xml = xmlAsserzione()
      await accede(await leggi(xml))
      expect(asserzione()).toEqual([])
      await expect(leggi(xml, CONTROLLI_ACCESI)).resolves.toBeDefined()
    })

    it.each<[string, OpzioniAsserzione, Array<{ motivo: string; scartoSecondi: number | null }>]>([
      [
        'scaduta da un’ora',
        { notOnOrAfter: fra(-3600), soggettoNotOnOrAfter: fra(-3600) },
        [{ motivo: 'scaduta', scartoSecondi: 3600 }],
      ],
      [
        'scaduta al limite esatto della tolleranza',
        { notOnOrAfter: fra(-300) },
        [{ motivo: 'scaduta', scartoSecondi: 300 }],
      ],
      [
        'scaduta solo nella conferma del soggetto',
        { soggettoNotOnOrAfter: fra(-900) },
        [{ motivo: 'scaduta', scartoSecondi: 900 }],
      ],
      [
        'non ancora valida',
        { notBefore: fra(400) },
        [{ motivo: 'non-ancora-valida', scartoSecondi: 400 }],
      ],
      [
        'emessa per un’altra applicazione',
        { destinatari: ['altra-app'] },
        [{ motivo: 'destinatario-diverso', scartoSecondi: null }],
      ],
      [
        // passport-saml guarda solo il primo destinatario: accendere il controllo bloccherebbe il login
        'WasteFlow presente ma non primo fra i destinatari',
        { destinatari: ['altra-app', ENTITY_ID] },
        [{ motivo: 'destinatario-non-primo', scartoSecondi: null }],
      ],
      [
        'senza destinatario',
        { condizioni: `<saml:Conditions NotOnOrAfter="${fra(58)}"/>` },
        [{ motivo: 'destinatario-assente', scartoSecondi: null }],
      ],
      [
        'data di inizio illeggibile',
        { notBefore: 'domani' },
        [{ motivo: 'data-non-leggibile', scartoSecondi: null }],
      ],
      [
        'scaduta e per un’altra applicazione',
        { notOnOrAfter: fra(-600), destinatari: ['altra-app'] },
        [
          { motivo: 'scaduta', scartoSecondi: 600 },
          { motivo: 'destinatario-diverso', scartoSecondi: null },
        ],
      ],
    ])('%s: il login passa e registra il motivo', async (_caso, opzioni, motivi) => {
      const xml = xmlAsserzione(opzioni)
      await accede(await leggi(xml))
      expect(asserzione()).toEqual([
        { evento: 'saml_osservazione_asserzione', esito: 'verrebbe-rifiutata', motivi },
      ])
      // Controprova: con i controlli accesi passport-saml la rifiuta davvero.
      await expect(leggi(xml, CONTROLLI_ACCESI)).rejects.toThrow()
    })

    it('scaduta entro la tolleranza di 5 minuti: nessuna segnalazione', async () => {
      const xml = xmlAsserzione({ notOnOrAfter: fra(-299), notBefore: fra(-360) })
      await accede(await leggi(xml))
      expect(asserzione()).toEqual([])
      await expect(leggi(xml, CONTROLLI_ACCESI)).resolves.toBeDefined()
    })

    it('senza alcuna scadenza: segnalata, varrebbe per sempre', async () => {
      const profilo = await leggi(xmlAsserzione())
      const doc = profilo.getAssertion()
      delete doc.Assertion.Conditions[0].$.NotOnOrAfter
      delete doc.Assertion.Subject
      await accede(profilo)
      expect(asserzione()[0].motivi).toEqual([{ motivo: 'scadenza-assente', scartoSecondi: null }])
    })

    it.each<[string, unknown]>([
      ['asserzione non esposta', undefined],
      ['asserzione vuota', () => null],
      ['asserzione senza la radice attesa', () => ({ Altro: {} })],
      [
        'errore interno della verifica',
        () => {
          throw new TypeError(`dato privato ${EMAIL}`)
        },
      ],
    ])('%s: il login passa e la verifica risulta non riuscita', async (_caso, getAssertion) => {
      await accede({ ...(await leggi(xmlAsserzione())), getAssertion })
      expect(asserzione()).toEqual([
        {
          evento: 'saml_osservazione_asserzione',
          esito: 'verifica-non-riuscita',
          errore: expect.any(String),
        },
      ])
    })

    it('anche il log in errore non blocca il login', async () => {
      warn.mockImplementation(() => {
        throw new Error('log non disponibile')
      })
      await accede(await leggi(xmlAsserzione({ destinatari: ['altra-app'] })))
    })

    it('login già rifiutato oggi: resta rifiutato, senza osservazioni', async () => {
      prisma.user.findMany.mockResolvedValue([])
      await expect(
        strategy.validate(await leggi(xmlAsserzione({ destinatari: ['altra-app'] })))
      ).rejects.toThrow('User not found')
      expect(warn).not.toHaveBeenCalled()
    })

    it('utente disabilitato, che il callback rifiuta: nessuna osservazione', async () => {
      prisma.user.findMany.mockResolvedValue([
        createMockUser({ id: 'utente-interno', disabilitatoIl: ADESSO }),
      ] as any)
      await accede(await leggi(xmlAsserzione({ destinatari: ['altra-app'] })))
      expect(warn).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()
    })

    it('nei log nessun dato personale né contenuto dell’asserzione; nessuna scrittura', async () => {
      await accede(
        await leggi(xmlAsserzione({ destinatari: ['altra-app'], notOnOrAfter: fra(-3600) }))
      )
      const testo = JSON.stringify([...warn.mock.calls, ...log.mock.calls])
      for (const vietato of [
        VALID_FISCAL_CODES.MARIO_ROSSI,
        EMAIL,
        'Mario',
        'G-transient',
        'altra-app',
        'Assertion',
      ]) {
        expect(testo).not.toContain(vietato)
      }
      expect(prisma.user.update).not.toHaveBeenCalled()
      expect(prisma.user.updateMany).not.toHaveBeenCalled()
    })
  })

  describe('identità Keycloak', () => {
    const identita = () => righe('saml_osservazione_identita')
    const riga = (esito: string) => ({
      evento: 'saml_osservazione_identita',
      esito,
      utenteId: 'utente-interno',
    })

    it.each<[string, Record<string, string>, string]>([
      ['mancante', {}, 'mancante'],
      ['vuoto', { keycloakId: '' }, 'mancante'],
      ['diverso', { keycloakId: ALTRO_KEYCLOAK_ID }, 'diverso'],
      ['uguale', { keycloakId: KEYCLOAK_ID }, 'uguale'],
    ])(
      'attributo %s: il login passa e registra il solo id interno',
      async (_c, attributi, esito) => {
        await accede(await leggi(xmlAsserzione({ attributi })))
        expect(identita()).toEqual([riga(esito)])
        const testo = JSON.stringify([...warn.mock.calls, ...log.mock.calls])
        for (const vietato of [
          KEYCLOAK_ID,
          ALTRO_KEYCLOAK_ID,
          EMAIL,
          VALID_FISCAL_CODES.MARIO_ROSSI,
        ]) {
          expect(testo).not.toContain(vietato)
        }
      }
    )

    it('solo la differenza è un avviso', async () => {
      await accede(await leggi(xmlAsserzione({ attributi: { keycloakId: KEYCLOAK_ID } })))
      expect(warn).not.toHaveBeenCalled()
      await accede(await leggi(xmlAsserzione({ attributi: { keycloakId: ALTRO_KEYCLOAK_ID } })))
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('nome dell’attributo configurabile', async () => {
      const leggiConfig = config.get.getMockImplementation() as (chiave: string) => unknown
      config.get.mockImplementation((chiave: string) =>
        chiave === 'SPID_KEYCLOAK_ID_ATTRIBUTE' ? 'idUtente' : leggiConfig(chiave)
      )
      await accede(
        await leggi(
          xmlAsserzione({ attributi: { idUtente: KEYCLOAK_ID, keycloakId: ALTRO_KEYCLOAK_ID } })
        )
      )
      expect(identita()).toEqual([riga('uguale')])
    })

    it('errore interno del confronto: il login passa', async () => {
      const profilo = await leggi(xmlAsserzione())
      Object.defineProperty(profilo, 'attributes', {
        get: () => {
          throw new TypeError(`dato privato ${EMAIL}`)
        },
      })
      await accede(profilo)
      expect(identita()).toEqual([
        {
          evento: 'saml_osservazione_identita',
          esito: 'verifica-non-riuscita',
          errore: 'TypeError',
        },
      ])
    })

    it('la verifica dell’asserzione in errore non salta il confronto dell’identità', async () => {
      const profilo = await leggi(xmlAsserzione({ attributi: { keycloakId: KEYCLOAK_ID } }))
      await accede({ ...profilo, getAssertion: undefined })
      expect(identita()).toEqual([riga('uguale')])
    })
  })
})
