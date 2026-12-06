/**
 * `SbloccaLottoUseCase` (I9, T3) contro un Postgres reale, COME `wasteflow_app`: ruolo SUPER_ADMIN,
 * conferma, rapporto `CHIUSO` alla versione indicata, verbale, classificazione per riga, traccia,
 * anteprima che non cambia nulla.
 */
import { PrismaClient } from '@prisma/client'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55528/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import {
  aziendaPerSblocco,
  concludiLotto,
  creaFirImportato,
  lottoConcluso,
  movimentoPerSblocco,
  rapportoChiusoDiProva,
} from '../../../test-support/migrazione/sblocco-di-test'
import { RapportoNonTrovatoError, VersioneCambiataError } from '../riconciliazione/errori'
import { DataObbligoNonValidaError, ObbligoRentriService } from './obbligo-rentri.service'
import { RiconciliazioneService } from '../riconciliazione/riconciliazione.service'
import {
  DataObbligoMancanteError,
  LottoGiaSbloccatoError,
  LottoNonSbloccabileError,
  LottoNonTrovatoError,
  RapportoNonChiusoError,
  RegistroNonCollegatoError,
  SbloccoNonConsentitoError,
  SbloccoSenzaConfermaError,
  VerbaleDecadutoError,
  VerbaleMancanteError,
} from './errori-sblocco'
import { SbloccaLottoUseCase } from './sblocca-lotto.use-case'
import { BadRequestException } from '@nestjs/common'
import { randomUUID } from 'crypto'
import { AZIENDA_PIATTAFORMA_ID } from '../../../core/context/azienda-piattaforma'

describe('SbloccaLottoUseCase — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let uc: SbloccaLottoUseCase
  const tenantCreati: string[] = []
  const logger: any = {
    setContext: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }

  async function scenario(
    opzioni: { verbale?: boolean; chiuso?: boolean; obbligoDal?: string | null } = {}
  ) {
    const az = await aziendaPerSblocco(owner, {
      ruolo: 'SUPER_ADMIN',
      obbligoDal: opzioni.obbligoDal,
    })
    tenantCreati.push(az.tenantId)
    const lotto = await lottoConcluso(owner, az.tenantId)
    const giaSu = await movimentoPerSblocco(owner, az, lotto, {
      identificativo: 'M0000000000000000009',
    })
    const coda = await movimentoPerSblocco(owner, az, lotto)
    const fuori = await movimentoPerSblocco(owner, az, lotto, { data: '2024-06-01T10:00:00Z' })
    await concludiLotto(owner, lotto)
    const rap = await rapportoChiusoDiProva(owner, az, [lotto], {
      verbale: opzioni.verbale,
      chiuso: opzioni.chiuso,
    })
    const richiesta = {
      tenantId: az.tenantId,
      lottoId: lotto,
      radiceId: rap.radiceId,
      versione: rap.versione,
      utenteId: az.utenteId,
      ruolo: 'SUPER_ADMIN',
    }
    return { az, lotto, giaSu, coda, fuori, rap, richiesta }
  }

  const statoDi = async (movimentoId: string) =>
    (await owner.movimentoTrasmissioneRentri.findUniqueOrThrow({ where: { movimentoId } })).stato

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    uc = new SbloccaLottoUseCase(app, logger)
  })

  afterAll(async () => {
    if (tenantCreati.length > 0) await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
  })

  it('sblocca: classifica ogni riga, scrive la traccia e restituisce i conteggi', async () => {
    const s = await scenario()
    const esito = await uc.sblocca({ ...s.richiesta, conferma: true })
    expect(esito).toMatchObject({
      giaSuRentri: 1,
      daTrasmettere: 1,
      nonTrasmissibili: 1,
      firSbloccati: 0,
    })
    expect(await statoDi(s.giaSu.movimentoId)).toBe('GIA_SU_RENTRI')
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_TRASMETTERE')
    expect(await statoDi(s.fuori.movimentoId)).toBe('NON_TRASMISSIBILE')
    const traccia = await owner.sbloccoImport.findUniqueOrThrow({
      where: { lottoImportId: s.lotto },
    })
    expect(traccia).toMatchObject({
      id: esito.sbloccoId,
      sbloccatoDa: s.az.utenteId,
      rapportoRadiceId: s.rap.radiceId,
      rapportoVersione: 1,
      verbaleSha256: s.rap.verbaleSha256,
    })
    expect(traccia.obbligoDal.toISOString().slice(0, 10)).toBe('2025-02-13')
    expect(logger.info).toHaveBeenCalledWith(
      'Invio dell import sbloccato',
      expect.objectContaining({ lottoId: s.lotto, daTrasmettere: 1 })
    )
  })

  it('il rapporto letto mostra i lotti e, dopo lo sblocco, la sua traccia', async () => {
    const s = await scenario()
    const servizio = new RiconciliazioneService(app, logger)
    const prima = await servizio.leggi(s.az.tenantId, s.rap.radiceId)
    expect(prima.lotti).toEqual([
      expect.objectContaining({
        id: s.lotto,
        ambito: 'REGISTRO',
        stato: 'COMPLETATO',
        sblocco: null,
      }),
    ])
    await uc.sblocca({ ...s.richiesta, conferma: true })
    const dopo = await servizio.leggi(s.az.tenantId, s.rap.radiceId)
    expect(dopo.lotti[0].sblocco).toMatchObject({
      sbloccatoDa: s.az.utenteId,
      giaSuRentri: 1,
      daTrasmettere: 1,
      nonTrasmissibili: 1,
      firSbloccati: 0,
    })
  })

  it('D7: con un lotto annullato nel rapporto il verbale e decaduto: VerbaleDecadutoError, nulla cambia', async () => {
    const s = await scenario()
    await owner.$transaction(async tx => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`)
      await tx.lottoImport.update({ where: { id: s.lotto }, data: { stato: 'ANNULLATO' } })
    })
    await expect(uc.sblocca({ ...s.richiesta, conferma: true })).rejects.toBeInstanceOf(
      VerbaleDecadutoError
    )
    expect(await owner.sbloccoImport.count({ where: { tenantId: s.az.tenantId } })).toBe(0)
  })

  it('la data d inizio dell obbligo e quella dell azienda, e finisce nella traccia', async () => {
    const s = await scenario({ obbligoDal: '2024-01-01' })
    const esito = await uc.sblocca({ ...s.richiesta, conferma: true })
    // Con l'obbligo dal 2024 il movimento di giugno 2024 e' dentro.
    expect(esito).toMatchObject({ daTrasmettere: 2, nonTrasmissibili: 0, obbligoDal: '2024-01-01' })
    const traccia = await owner.sbloccoImport.findUniqueOrThrow({
      where: { lottoImportId: s.lotto },
    })
    expect(traccia.obbligoDal.toISOString().slice(0, 10)).toBe('2024-01-01')
  })

  it('senza la data dell azienda: DataObbligoMancanteError, anche per l anteprima', async () => {
    const s = await scenario({ obbligoDal: null })
    await expect(uc.sblocca({ ...s.richiesta, conferma: true })).rejects.toBeInstanceOf(
      DataObbligoMancanteError
    )
    await expect(uc.anteprima(s.richiesta)).rejects.toBeInstanceOf(DataObbligoMancanteError)
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
  })

  it('registro non collegato: RegistroNonCollegatoError con il numero dei movimenti', async () => {
    const s = await scenario()
    await owner.registroRifiuti.update({
      where: { id: s.az.registroId },
      data: { identificativoRentri: null },
    })
    const e = await uc.sblocca({ ...s.richiesta, conferma: true }).catch(x => x)
    expect(e).toBeInstanceOf(RegistroNonCollegatoError)
    expect(e.movimenti).toBe(2)
  })

  it('l azienda: la data si legge, si imposta (solo SUPER_ADMIN) e si toglie', async () => {
    const s = await scenario({ obbligoDal: null })
    const servizio = new ObbligoRentriService(app, logger)
    expect(await servizio.leggi(s.az.tenantId)).toBeNull()
    await expect(
      servizio.imposta(s.az.tenantId, '2025-08-14', s.az.utenteId, 'ADMIN')
    ).rejects.toBeInstanceOf(SbloccoNonConsentitoError)
    expect(await servizio.imposta(s.az.tenantId, '2025-08-14', s.az.utenteId, 'SUPER_ADMIN')).toBe(
      '2025-08-14'
    )
    expect(await servizio.leggi(s.az.tenantId)).toBe('2025-08-14')
    for (const male of ['14/08/2025', '2025-13-45', '2019-01-01', '2099-01-01'])
      await expect(
        servizio.imposta(s.az.tenantId, male, s.az.utenteId, 'SUPER_ADMIN')
      ).rejects.toBeInstanceOf(DataObbligoNonValidaError)
    expect(await servizio.imposta(s.az.tenantId, null, s.az.utenteId, 'SUPER_ADMIN')).toBeNull()
    const letto = await new RiconciliazioneService(app, logger).leggi(s.az.tenantId, s.rap.radiceId)
    expect(letto.obbligoRegistroRentriDal).toBeNull()
  })

  it('ogni modifica dell inizio dell obbligo lascia l audit nell azienda (prima/dopo, chi)', async () => {
    const s = await scenario({ obbligoDal: null })
    const servizio = new ObbligoRentriService(app, logger)
    await servizio.imposta(s.az.tenantId, '2025-08-14', s.az.utenteId, 'SUPER_ADMIN')
    await servizio.imposta(s.az.tenantId, '2026-02-13', s.az.utenteId, 'SUPER_ADMIN')
    await servizio.imposta(s.az.tenantId, null, s.az.utenteId, 'SUPER_ADMIN')
    const audit = await owner.activityLog.findMany({
      where: { tenantId: s.az.tenantId, action: 'RENTRI_OBBLIGO_REGISTRO_IMPOSTATO' },
      orderBy: { createdAt: 'asc' },
    })
    expect(audit.map(a => a.metadata)).toEqual([
      { prima: null, dopo: '2025-08-14' },
      { prima: '2025-08-14', dopo: '2026-02-13' },
      { prima: '2026-02-13', dopo: null },
    ])
    expect(audit.every(a => a.userId === s.az.utenteId)).toBe(true)
    // Una data non valida o un ruolo diverso non scrivono nulla.
    await servizio.imposta(s.az.tenantId, '2019-01-01', s.az.utenteId, 'SUPER_ADMIN').catch(() => 0)
    await servizio.imposta(s.az.tenantId, '2025-08-14', s.az.utenteId, 'ADMIN').catch(() => 0)
    expect(
      await owner.activityLog.count({
        where: { tenantId: s.az.tenantId, action: 'RENTRI_OBBLIGO_REGISTRO_IMPOSTATO' },
      })
    ).toBe(3)
  })

  it('l azienda piattaforma non riceve la data dell obbligo', async () => {
    const servizio = new ObbligoRentriService(app, logger)
    await expect(
      servizio.imposta(AZIENDA_PIATTAFORMA_ID, '2025-08-14', randomUUID(), 'SUPER_ADMIN')
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  it('sblocca anche i FIR importati del lotto', async () => {
    const s = await scenario()
    const lottoFir = await lottoConcluso(owner, s.az.tenantId, 'FIR')
    const fir = await creaFirImportato(owner, s.az, lottoFir)
    await concludiLotto(owner, lottoFir)
    const rap = await rapportoChiusoDiProva(owner, s.az, [lottoFir])
    const esito = await uc.sblocca({
      ...s.richiesta,
      lottoId: lottoFir,
      radiceId: rap.radiceId,
      versione: rap.versione,
      conferma: true,
    })
    expect(esito.firSbloccati).toBe(1)
    expect((await owner.fIR.findUniqueOrThrow({ where: { id: fir } })).bloccatoInvio).toBe(false)
  })

  it('solo un SUPER_ADMIN sblocca (anche un ADMIN dell azienda no), e non cambia nulla', async () => {
    const s = await scenario()
    for (const ruolo of ['ADMIN', 'OPERATOR', 'VIEWER', '']) {
      await expect(uc.sblocca({ ...s.richiesta, ruolo, conferma: true })).rejects.toBeInstanceOf(
        SbloccoNonConsentitoError
      )
      await expect(uc.anteprima({ ...s.richiesta, ruolo })).rejects.toBeInstanceOf(
        SbloccoNonConsentitoError
      )
    }
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
  })

  it('senza conferma esplicita non sblocca', async () => {
    const s = await scenario()
    await expect(uc.sblocca({ ...s.richiesta, conferma: false })).rejects.toBeInstanceOf(
      SbloccoSenzaConfermaError
    )
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
  })

  it('una versione diversa da quella letta: VersioneCambiataError con la versione attuale', async () => {
    const s = await scenario()
    const e = await uc.sblocca({ ...s.richiesta, versione: 7, conferma: true }).catch(x => x)
    expect(e).toBeInstanceOf(VersioneCambiataError)
    expect(e.attuale).toBe(1)
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
  })

  it('rapporto inesistente per l azienda: RapportoNonTrovatoError', async () => {
    const s = await scenario()
    const altra = await scenario()
    await expect(
      uc.sblocca({ ...s.richiesta, radiceId: altra.rap.radiceId, conferma: true })
    ).rejects.toBeInstanceOf(RapportoNonTrovatoError)
  })

  it('rapporto non chiuso: RapportoNonChiusoError', async () => {
    const s = await scenario({ chiuso: false })
    await expect(uc.sblocca({ ...s.richiesta, conferma: true })).rejects.toBeInstanceOf(
      RapportoNonChiusoError
    )
  })

  it('rapporto che non comprende il lotto: RapportoNonChiusoError', async () => {
    const s = await scenario()
    const altroLotto = await lottoConcluso(owner, s.az.tenantId)
    await concludiLotto(owner, altroLotto)
    await expect(
      uc.sblocca({ ...s.richiesta, lottoId: altroLotto, conferma: true })
    ).rejects.toBeInstanceOf(RapportoNonChiusoError)
  })

  it('senza verbale: VerbaleMancanteError', async () => {
    const s = await scenario({ verbale: false })
    await expect(uc.sblocca({ ...s.richiesta, conferma: true })).rejects.toBeInstanceOf(
      VerbaleMancanteError
    )
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
  })

  it('lotto di un altra azienda: LottoNonTrovatoError', async () => {
    const s = await scenario()
    const altra = await scenario()
    await expect(
      uc.sblocca({ ...s.richiesta, lottoId: altra.lotto, conferma: true })
    ).rejects.toBeInstanceOf(LottoNonTrovatoError)
  })

  it('lotto di anagrafiche: LottoNonSbloccabileError', async () => {
    const s = await scenario()
    const anag = await lottoConcluso(owner, s.az.tenantId, 'ANAGRAFICHE')
    await concludiLotto(owner, anag)
    const rap = await rapportoChiusoDiProva(owner, s.az, [anag])
    await expect(
      uc.sblocca({
        ...s.richiesta,
        lottoId: anag,
        radiceId: rap.radiceId,
        versione: rap.versione,
        conferma: true,
      })
    ).rejects.toBeInstanceOf(LottoNonSbloccabileError)
  })

  it('un secondo sblocco: LottoGiaSbloccatoError, e il primo resta com e', async () => {
    const s = await scenario()
    await uc.sblocca({ ...s.richiesta, conferma: true })
    await expect(uc.sblocca({ ...s.richiesta, conferma: true })).rejects.toBeInstanceOf(
      LottoGiaSbloccatoError
    )
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_TRASMETTERE')
  })

  it('l anteprima da gli stessi conteggi dello sblocco e non cambia nulla (nemmeno la traccia)', async () => {
    const s = await scenario()
    const prima = await uc.anteprima(s.richiesta)
    expect(prima).toEqual({
      giaSuRentri: 1,
      daTrasmettere: 1,
      nonTrasmissibili: 1,
      firSbloccati: 0,
      obbligoDal: '2025-02-13',
    })
    expect(await statoDi(s.coda.movimentoId)).toBe('DA_RICONCILIARE')
    expect(await owner.sbloccoImport.count({ where: { tenantId: s.az.tenantId } })).toBe(0)
    const vero = await uc.sblocca({ ...s.richiesta, conferma: true })
    const { sbloccoId: _id, ...conteggi } = vero
    expect(conteggi).toEqual(prima)
  })

  it('l anteprima rifiuta le stesse condizioni (verbale mancante)', async () => {
    const s = await scenario({ verbale: false })
    await expect(uc.anteprima(s.richiesta)).rejects.toBeInstanceOf(VerbaleMancanteError)
  })
})
