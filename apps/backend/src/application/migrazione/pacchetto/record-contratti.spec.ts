import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import {
  scriviStagingContrattiProva,
  sezioneAddebitiDiProva,
  sezioneContrattiDiProva,
  TAGLIO_DI_PROVA,
} from '../../../test-support/migrazione/staging-contratti-di-prova'
import { apriStaging } from '../staging/lettore-staging'
import { PacchettoError } from './errori-pacchetto'
import { validaMappa } from './mappa-import'
import { preparaContratti, RisultatoContrattiPacchetto } from './prepara-contratti'
import { validaRecordRigaImport } from './record-contratti'

/** I12b L-d: un pacchetto alterato non deve poter sopprimere fatture future con i marcatori del pregresso. */
describe('validaRecordRigaImport: marcatori oltre il taglio', () => {
  let radice: string
  let r: RisultatoContrattiPacchetto
  const mappa = () =>
    validaMappa({
      ...mappaValida(),
      dataTaglio: TAGLIO_DI_PROVA,
      addebiti: sezioneAddebitiDiProva(),
      contratti: sezioneContrattiDiProva(),
    })
  const riga = (cod: number) => r.righe.find(x => x.legacyKey === `0001|RIG|${cod}`)!

  beforeAll(async () => {
    radice = await mkdtemp(join(tmpdir(), 'rec-con-'))
    const st = await scriviStagingContrattiProva(radice, 7_400_000 + (Date.now() % 100_000))
    r = await preparaContratti(await apriStaging(st.cartella), mappa())
  })
  afterAll(() => rm(radice, { recursive: true, force: true }))

  const anno = Number(TAGLIO_DI_PROVA.slice(0, 4))
  const dopoIlTaglio = `${anno + 1}-06-30`

  it('un PERIODO_CANONE che finisce al taglio passa, uno che finisce dopo il taglio no', () => {
    const m = mappa()
    const base = riga(2)
    const marcatore = (al: string) => ({
      ...base,
      marcatori: [{ tipo: 'PERIODO_CANONE' as const, chiaveCompetenza: `2024-01-01/${al}` }],
    })
    expect(() => validaRecordRigaImport(marcatore(TAGLIO_DI_PROVA), m)).not.toThrow()
    expect(() => validaRecordRigaImport(marcatore(dopoIlTaglio), m)).toThrow(PacchettoError)
  })

  it('una SCADENZA_FISSO con anno esplicito dopo il taglio e ACCETTATA (fatturata in anticipo dal gestionale precedente)', () => {
    const m = mappa()
    const base = riga(3)
    const alterata = {
      ...base,
      scadenze: [
        ...base.scadenze,
        { ordine: base.scadenze.length + 1, giorno: 30, mese: 6, anno: anno + 1 },
      ],
      marcatori: [{ tipo: 'SCADENZA_FISSO' as const, chiaveCompetenza: dopoIlTaglio }],
    }
    expect(() => validaRecordRigaImport(alterata, m)).not.toThrow()
    // ma il marcatore deve comunque coincidere con una scadenza della riga
    expect(() => validaRecordRigaImport({ ...alterata, scadenze: base.scadenze }, m)).toThrow(
      PacchettoError
    )
    expect(() => validaRecordRigaImport(base, m)).not.toThrow()
  })
})
