/**
 * GENERATO da `scripts/genera-schema.js` — NON modificare a mano.
 *
 * Copia verbatim di `CredentialsStatusResponse` e della chiusura transitiva dei suoi
 * `$ref`, dal contratto ufficiale `docs/contracts/rentri/ca-rentri.yaml`.
 * L'allineamento e' imposto da `test/schema-ca-rentri-allineato-al-contratto.test.ts`.
 */
export const SCHEMA_CA_RENTRI_STATUS = {
  "type": "object",
  "properties": {
    "identifier": {
      "type": "string",
      "description": "Identificativo delle credenziali di firma.",
      "nullable": true
    },
    "identificativo": {
      "type": "string",
      "description": "Identificativo del soggetto associato alle credenziali di firma.\n\n⚠️ Deprecato: utilizzare \"utente_nome_cognome\"",
      "nullable": true,
      "readOnly": true,
      "deprecated": true
    },
    "utente_nome_cognome": {
      "type": "string",
      "description": "Nome e cognome dell'utente utilizzatore del dispositivo associato alle credenziali di firma.",
      "nullable": true
    },
    "identificativo_altro": {
      "type": "string",
      "description": "Identificativo alternativo del soggetto associato alle credenziali di firma.\n\n⚠️ Deprecato: utilizzare \"utente_identificativo_altro\"",
      "nullable": true,
      "readOnly": true,
      "deprecated": true
    },
    "utente_identificativo_altro": {
      "type": "string",
      "description": "Identificativo alternativo o aggiuntivo dell'utente utilizzatore del dispositivo associato alle credenziali di firma.",
      "nullable": true
    },
    "user_name": {
      "type": "string",
      "description": "Identificativo (Codice Fiscale) dell'utente utilizzatore del dispositivo associato alle credenziali di firma (da SPID, CIE, CNS).",
      "nullable": true
    },
    "stato": {
      "allOf": [
        {
          "$ref": "#/components/schemas/Stato"
        }
      ],
      "description": "Stato.<p>Valori ammessi:<ul style=\"margin:0\"><li><i>Attivo</i> - Utilizzato per: Certificati, Dispositivi e Credenziali.</li><li><i>Eliminato</i> - Utilizzato per Certificati e Dispositivi.</li><li><i>Nuovo</i> - Utilizzato per Certificati.</li><li><i>Revocato</i> - Utilizzato per Certificati e Credenziali (eliminate).</li><li><i>Scaduto</i> - Utilizzato per Certificati.</li><li><i>Inattivo</i> - Utilizzato per Credenziali (stato assegnato a seguito del blocco del corrispondente dispositivo).</li></ul></p>"
    },
    "siti": {
      "type": "array",
      "items": {
        "$ref": "#/components/schemas/CredentialsSito"
      },
      "description": "Elenco delle unità locali sulle quali è possibile operare.",
      "nullable": true
    },
    "is_abbinato_solo_soggetto": {
      "type": "boolean",
      "description": "Indica se le credenziali sono abbinate direttamente al soggetto."
    }
  },
  "additionalProperties": false
} as const

/** Schemi raggiunti da `CredentialsStatusResponse` tramite `$ref`, verbatim dal contratto. */
export const DEFINIZIONI_CA_RENTRI_STATUS = {
  "CredentialsSito": {
    "type": "object",
    "properties": {
      "num_iscr_sito": {
        "type": "string",
        "nullable": true
      },
      "nome": {
        "type": "string",
        "nullable": true
      },
      "indirizzo": {
        "type": "string",
        "nullable": true
      },
      "civico": {
        "type": "string",
        "nullable": true
      },
      "comune_id": {
        "type": "string",
        "nullable": true
      },
      "provincia_id": {
        "type": "string",
        "nullable": true
      }
    },
    "additionalProperties": false
  },
  "Stato": {
    "enum": [
      "Attivo",
      "Eliminato",
      "Nuovo",
      "Revocato",
      "Scaduto",
      "Inattivo"
    ],
    "type": "string"
  }
} as const
