import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsIn,
  ValidateIf,
  IsBase64,
  Matches,
  Length,
} from 'class-validator'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { NUM_ISCR_SITO_PATTERN } from '../../../infrastructure/rentri/rentri-credential.service'

/**
 * DTO per impostare/aggiornare la credenziale RENTRI del tenant corrente.
 *
 * Supporta DUE modalità alternative e mutuamente esclusive:
 *  1. PEM diretto:  { clientId, certificatePem, privateKeyPem, ... }
 *  2. PKCS#12:      { clientId, pkcs12Base64, pkcs12Passphrase, ... }
 *
 * La validazione richiede almeno una delle due (vedi `ValidateIf`): se manca
 * `pkcs12Base64`, allora certificatePem+privateKeyPem diventano obbligatori; se
 * `pkcs12Base64` è presente, passphrase e clientId restano obbligatori ma i PEM
 * sono ignorati.
 *
 * SICUREZZA: questo DTO trasporta segreti (chiave privata / PKCS#12). Non deve
 * MAI essere serializzato nei log né restituito nelle risposte.
 */
export class SetRentriCredentialDto {
  @ApiProperty({ example: 'rentri-client-id', description: 'Client ID RENTRI del tenant' })
  @IsString()
  @IsNotEmpty()
  clientId: string

  // --- Modalità 1: PEM diretto ---
  // Obbligatorio solo se NON è stato fornito un PKCS#12.

  @ApiPropertyOptional({
    description: 'Certificato in formato PEM (alternativo al PKCS#12)',
  })
  @ValidateIf((o: SetRentriCredentialDto) => !o.pkcs12Base64)
  @IsString()
  @IsNotEmpty()
  certificatePem?: string

  @ApiPropertyOptional({
    description: 'Chiave privata in formato PEM (alternativa al PKCS#12)',
  })
  @ValidateIf((o: SetRentriCredentialDto) => !o.pkcs12Base64)
  @IsString()
  @IsNotEmpty()
  privateKeyPem?: string

  // --- Modalità 2: PKCS#12 (.p12/.pfx) ---
  // Obbligatorio solo se NON sono stati forniti i PEM diretti.

  @ApiPropertyOptional({
    description: 'Container PKCS#12 (.p12/.pfx) codificato base64 (alternativo ai PEM)',
  })
  @ValidateIf((o: SetRentriCredentialDto) => !o.certificatePem && !o.privateKeyPem)
  @IsString()
  @IsNotEmpty()
  @IsBase64()
  pkcs12Base64?: string

  @ApiPropertyOptional({
    description: 'Passphrase del PKCS#12 (obbligatoria se si carica un PKCS#12)',
  })
  @ValidateIf((o: SetRentriCredentialDto) => !!o.pkcs12Base64)
  @IsString()
  @IsNotEmpty()
  pkcs12Passphrase?: string

  // --- Opzioni comuni ---

  @ApiPropertyOptional({
    enum: ['RS256', 'ES256'],
    description:
      "Facoltativo, solo di controllo: l'algoritmo si ricava dalla chiave (RSA → RS256, EC P-256 → ES256). Se indicato e diverso da quello ricavato, il caricamento è rifiutato (400).",
  })
  @IsOptional()
  @IsIn(['RS256', 'ES256'])
  algorithm?: 'RS256' | 'ES256'

  @ApiPropertyOptional({
    enum: ['demo', 'live'],
    example: 'demo',
    description:
      "Ambiente RENTRI del certificato: demo o live (produzione). Se manca resta l'ambiente salvato.",
  })
  @IsOptional()
  @IsIn(['demo', 'live'])
  environment?: 'demo' | 'live'

  @ApiPropertyOptional({
    deprecated: true,
    example: 'OP1234ABC123456-RM1234',
    description:
      "DEPRECATO (R2 multi-sede): usare invece POST /rentri/unita-locali. Mantenuto solo per compatibilità finché la migrazione del dato esistente non è verificata in produzione (stessa cautela di rentriProtocolNumber). Numero di iscrizione dell'unità locale RENTRI del tenant (num_iscr_sito).",
  })
  @IsOptional()
  @IsString()
  @Matches(NUM_ISCR_SITO_PATTERN, {
    message:
      "numIscrSito non valido: formato atteso dell'unità locale RENTRI (es. OP1234ABC123456-RM1234)",
  })
  numIscrSito?: string

  @ApiPropertyOptional({
    example: 'MI00001234',
    description:
      "Numero di iscrizione dell'OPERATORE (R4 Task 3), necessario per leggere le unità locali dall'ente " +
      '(GET /anagrafiche/v1.0/operatore/{num_iscr}/siti). Nessun vincolo di formato: anagrafiche.yaml lo dichiara stringa semplice.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  numIscrOperatore?: string

  @ApiPropertyOptional({
    description:
      'Identificativo delle credenziali di FIRMA REMOTA RENTRI (`credentials_id`, API ca-rentri — R3 Task 3). ' +
      "Si ottiene con il boarding sul portale RENTRI (QR Code + PIN dall'area Operatori): è un passo umano, " +
      'WasteFlow non può crearlo. Senza questo valore le operazioni che richiedono una firma (accettazione, ' +
      'annullamento, ...) restano bloccate nello stato Firma*. Esattamente 9 caratteri: ca-rentri.yaml dichiara ' +
      'minLength/maxLength 9 su credentials/info, authorize e sign-hash. È un identificativo, NON un segreto: la chiave privata resta sempre presso RENTRI.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Length(9, 9, {
    message: "L'identificativo delle credenziali di firma remota deve avere 9 caratteri",
  })
  credentialsIdFirmaRemota?: string
}
