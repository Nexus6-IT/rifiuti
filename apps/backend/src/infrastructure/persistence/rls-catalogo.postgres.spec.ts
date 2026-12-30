import { PrismaClient } from '@prisma/client'

/**
 * RLS pezzo 3, Task 3 e pezzo 4, Task 1-2: controllo sul catalogo. L'elenco delle tabelle NON e'
 * scritto a mano: viene da `information_schema.columns`, cosi' una tabella futura con
 * `tenant_id` e senza policy fa fallire il test. Ogni tabella ha ESATTAMENTE due policy:
 * l'isolamento e la sola lettura per `wasteflow_lettura`.
 */
const ESPR = "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)"

// Espressione normalizzata da pg_policies per role_permissions (come ESPR per le altre).
const ESPR_VIA_RUOLO =
  '(EXISTS ( SELECT 1\n   FROM roles r\n  WHERE (r.id = role_permissions.role_id)))'

// Escluse volute: se una cambia, il test lo rende esplicito.
const SENZA_RLS = ['tenants', 'access_requests']

type PolicyRiga = {
  policyname: string
  permissive: string
  cmd: string
  roles: string
  qual: string | null
  with_check: string | null
}

const SOLA_LETTURA: PolicyRiga = {
  policyname: 'sola_lettura',
  permissive: 'PERMISSIVE',
  cmd: 'SELECT',
  roles: '{wasteflow_lettura}',
  qual: 'true',
  with_check: null,
}

describe('RLS: catalogo delle tabelle per azienda', () => {
  let prisma: PrismaClient

  beforeAll(async () => {
    prisma = new PrismaClient()
    await prisma.$connect()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  const policyDi = (tabella: string) =>
    prisma.$queryRawUnsafe<PolicyRiga[]>(
      `SELECT policyname, permissive, cmd, roles::text AS roles, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = '${tabella}' ORDER BY policyname`
    )

  it('ogni tabella con tenant_id ha RLS, FORCE e esattamente isolamento_azienda + sola_lettura', async () => {
    const righe = await prisma.$queryRaw<
      Array<{ tabella: string; rls: boolean; forzata: boolean }>
    >`
      SELECT c.relname AS tabella, c.relrowsecurity AS rls, c.relforcerowsecurity AS forzata
      FROM information_schema.columns k
      JOIN pg_class c ON c.relname = k.table_name AND c.relkind = 'r'
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE k.table_schema = 'public' AND k.column_name = 'tenant_id'
      ORDER BY 1`
    // 67 dalla fase 4.3: le tre tabelle dei legami (`legami_movimento`, `righe_legame_movimento`,
    // `impostazioni_fatturazione`) sono provate per nome in
    // `application/legami-movimento/legami-movimento.schema.postgres.spec.ts`.
    // 77 dalla 4.4c (Task 29): `mappature_export_contabile`, provata per nome in
    // `application/fatturazione/adattatori/mappature.service.postgres.spec.ts`.
    // 76 dalla fase 4.4a: le nove tabelle della fatturazione per periodo sono provate per nome in
    // `application/fatturazione/fatturazione.schema.postgres.spec.ts`.
    // 82 dalla 4.9b (T8): `regole_consorzio` e `dati_consorzio_movimento`, provate in
    // `application/comunicazioni/marcatura-consorzi.schema.postgres.spec.ts`.
    // 80: 79 dalla 4.9a (T0, `comunicazioni_consorzi` e `comunicazioni_consorzi_movimenti`, provate in
    // `application/comunicazioni/comunicazioni.schema.postgres.spec.ts`) + `ritiri` della 4.7 (T1,
    // provata in `ritiri-migration.postgres.spec.ts`).
    // 84 dalla 4.8b (B2): `agenti_pesa` e `letture_pesa`, provate in
    // `pese-agenti-schema.postgres.spec.ts`.
    // 85 dalla 3.1 (Task 2): `lotti_import`, provata in
    // `application/migrazione/lotti-import.schema.postgres.spec.ts`.
    // 88 dalla 4.9c-f (PR A): `dati_tracciato_movimento`, `anagrafica_comunicazioni_sede` e
    // `configurazione_comunicazione_sede`, provate in
    // `application/comunicazioni/tracciati.schema.postgres.spec.ts`.
    // 92 dalla 4.5a: `configurazioni_sdi`, `trasmissioni_sdi`, `notifiche_sdi` e `eventi_sdi_ricevuti`,
    // provate per nome in `application/sdi/sdi.schema.postgres.spec.ts`.
    // 93 dall'app campo (P1): `autisti`, provata in `application/campo/autisti.postgres.spec.ts`.
    // 94 dal FIR in viaggio (P1): `fir_sessioni_firma_rentri`, provata in
    // `application/rentri/sessioni-firma-rentri.postgres.spec.ts`.
    // 95 dall'app campo (P4): `eventi_campo`, provata in `application/campo/eventi-campo.postgres.spec.ts`.
    // 96 dall'app campo (P5): `allegati_campo`, provata in `application/campo/allegati-campo.postgres.spec.ts`.
    // 97 dal FIR in viaggio (P2): `fir_eventi_rentri`, provata in
    // `application/rentri/eventi-fir-rentri.postgres.spec.ts`.
    // 99 dall'app campo (P6): `ricevute_ritiro` e `invii_ricevuta_ritiro`, provate in
    // `application/campo/ricevute-ritiro.postgres.spec.ts`.
    // 101 dal web push (P7): `sottoscrizioni_push` e `preferenze_push`, provate in `application/campo/push-campo.postgres.spec.ts`.
    // 102 dalle esportazioni XML del registro (eREGI E6): `esportazioni_registro_rentri`, provata in
    // `application/rentri/registro/esportazioni-registro-rentri.schema.postgres.spec.ts`.
    // 105 dalla riconciliazione dell'import (I8): `rapporti_riconciliazione`, `campioni_riconciliazione` e
    // `verbali_riconciliazione`, provate per nome in
    // `application/migrazione/riconciliazione/riconciliazione.schema.postgres.spec.ts`.
    // 106 dal FIR in viaggio (P8): `fir_destinatari_successivi`, provata in
    // `application/rentri/destinatari-successivi.postgres.spec.ts`.
    // 107 dal FIR in viaggio (P9): `fir_xfir_rentri`, provata in `application/rentri/xfir-rentri.postgres.spec.ts`.
    // 108 dal FIR in viaggio (P10): `fir_copie_rentri`, provata in `application/rentri/copie-rentri.postgres.spec.ts`.
    // 109 dal FIR in viaggio (P12): `fir_trasmissioni_rentri`, provata in `application/rentri/trasmissioni-rentri.postgres.spec.ts`.
    // 110 dal FIR in viaggio (P11): `fir_copie_cartacee_rentri`, provata in
    // `application/rentri/copie-cartacee-rentri.postgres.spec.ts`.
    // 111 dalla credenziale CA-RENTRI per persona (app campo, C1): `credenziali_firma_persona`, provata in
    // `application/rentri/credenziali-firma-persona.schema.postgres.spec.ts`.
    // 112 dallo sblocco dell'invio dell'import (I9): `sblocchi_import`, provata in
    // `application/migrazione/sblocco/sblocco.schema.postgres.spec.ts`.
    // 113 dall'annullamento del lotto di import (I10): `annullamenti_lotto_import`, provata in
    // `application/migrazione/annullamento/annullamento.schema.postgres.spec.ts`.
    // 114-116 dall'archivio degli anni precedenti (I11): `archivi_importati`, `righe_archivio_importato` e
    // `documenti_archivio_importato`, provate per nome in
    // `application/migrazione/archivio/archivio-importato.schema.postgres.spec.ts`.
    // 117-120 dalla conservazione a norma (C1): `configurazioni_conservazione`, `pacchetti_conservazione`,
    // `documenti_pacchetto_conservazione` e `eventi_pacchetto_conservazione`, provate per nome in
    // `application/conservazione/conservazione.schema.postgres.spec.ts`.
    // 121-122 dalla continuita' RENTRI (pila 8, K3): `rentri_continuita_periodi` e `rentri_riallineamenti`, provate per nome in
    // `application/rentri/continuita/continuita.schema.postgres.spec.ts`. `rentri_stato_ente_eventi` e' globale (senza tenant): fuori.
    // 123 dalle scansioni del FIR cartaceo salvate in continuita' (pila 14, P3a): `rentri_copie_cartacee_differite`,
    // provata per nome in `application/rentri/continuita/copie-differite/copie-differite.postgres.spec.ts`.
    // 124-125 dalle fatture passive (4.5p): file_fatture_ricevute e fatture_ricevute, provate per nome in
    // application/sdi/ricevute/fatture-ricevute.schema.postgres.spec.ts.
    // 126-128 dalla pianificazione dei giri: `zone_giro`, `zone_giro_comuni`, `zone_giro_automezzi`, provate per nome in
    // `application/giri/giri.schema.postgres.spec.ts`.
    // 129 dagli indirizzi del webhook SDI di prima di un cambio (pila 19): `token_webhook_sdi_precedenti`,
    // provata in `application/sdi/ricevute-sdi.postgres.spec.ts`.
    expect(righe.length).toBe(129)
    for (const r of righe) {
      expect({ t: r.tabella, rls: r.rls, forzata: r.forzata }).toEqual({
        t: r.tabella,
        rls: true,
        forzata: true,
      })
      // Un'altra policy qualunque (o una mancante) fa fallire.
      expect({ t: r.tabella, policy: await policyDi(r.tabella) }).toEqual({
        t: r.tabella,
        policy: [
          {
            policyname: 'isolamento_azienda',
            permissive: 'PERMISSIVE',
            cmd: 'ALL',
            roles: '{public}',
            qual: ESPR,
            with_check: ESPR,
          },
          SOLA_LETTURA,
        ],
      })
    }
  })

  it('le esclusioni volute restano senza RLS', async () => {
    const righe = await prisma.$queryRaw<
      Array<{ tabella: string; rls: boolean; forzata: boolean }>
    >`
      SELECT relname AS tabella, relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
      WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
        AND relname IN ('tenants', 'access_requests')`
    expect(righe.map(r => r.tabella).sort()).toEqual([...SENZA_RLS].sort())
    for (const r of righe)
      expect({ t: r.tabella, rls: r.rls, forzata: r.forzata }).toEqual({
        t: r.tabella,
        rls: false,
        forzata: false,
      })
  })

  it('role_permissions ha RLS, FORCE e solo isolamento_via_ruolo (tramite roles) + sola_lettura', async () => {
    const [t] = await prisma.$queryRaw<Array<{ rls: boolean; forzata: boolean }>>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS forzata FROM pg_class
      WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname = 'role_permissions'`
    expect(t).toEqual({ rls: true, forzata: true })
    expect(await policyDi('role_permissions')).toEqual([
      {
        policyname: 'isolamento_via_ruolo',
        permissive: 'PERMISSIVE',
        cmd: 'ALL',
        roles: '{public}',
        qual: ESPR_VIA_RUOLO,
        with_check: ESPR_VIA_RUOLO,
      },
      SOLA_LETTURA,
    ])
  })
})
