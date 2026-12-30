import type { INestApplication } from '@nestjs/common'
import { jsonConLimite } from '../../core/http/json-con-limite'

/**
 * Una giornata al tetto dei DTO (2000 ritiri in 500 giri, con sbloccati e autisti esclusi) pesa circa
 * 300 KB, oltre i 100 KB del parser JSON predefinito.
 */
const LIMITE = '400kb'

/** Alza il limite del corpo per le sole rotte della pianificazione. Va chiamata prima di `listen`/`init`. */
export function limitaCorpoGiri(app: INestApplication, prefisso: string): void {
  for (const rotta of ['proposta', 'valuta', 'conferma']) {
    app.use(`${prefisso}/giri/${rotta}`, jsonConLimite(LIMITE))
  }
}
