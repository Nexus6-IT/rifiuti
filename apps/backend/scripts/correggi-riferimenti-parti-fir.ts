/**
 * Linea di comando della correzione dei riferimenti sporchi delle parti dei FIR (G9, pila 7).
 * La logica, testata in CI, sta in `src/application/fir/correggi-riferimenti-parti.ts`: qui solo
 * argomenti, connessione e stampa. Di default NON scrive (`--verifica`); scrive solo con `--applica`.
 *
 * Eseguire DA apps/backend:
 *   DATABASE_URL=... npx ts-node -P tsconfig.json scripts/correggi-riferimenti-parti-fir.ts [--verifica|--applica] [--rapporto=file.json]
 */
import { writeFileSync } from 'fs'
import { PrismaClient } from '@prisma/client'
import { creaPrismaServiceApplicativo } from '../src/infrastructure/persistence/prisma.service'
import {
  correggiRiferimentiPartiFir,
  leggiArgomenti,
} from '../src/application/fir/correggi-riferimenti-parti'

async function main(): Promise<void> {
  const { applica, rapporto } = leggiArgomenti(process.argv.slice(2))
  const lettura = new PrismaClient()
  const scrittura = applica ? creaPrismaServiceApplicativo() : undefined
  try {
    const r = await correggiRiferimentiPartiFir({ lettura, scrittura, applica })
    console.log(
      `${applica ? 'APPLICATO' : 'VERIFICA (nessuna scrittura)'}: ${r.sporche} riferimenti sporchi su ${r.firsTotali} FIR, ${r.aziende} aziende`
    )
    for (const [esito, n] of Object.entries(r.riepilogo)) console.log(`  ${esito}: ${n}`)
    if (rapporto) {
      writeFileSync(rapporto, JSON.stringify(r, null, 2))
      console.log(`Rapporto: ${rapporto}`)
    }
  } finally {
    await lettura.$disconnect()
  }
}

if (require.main === module) {
  main().then(
    () => process.exit(0),
    e => {
      console.error(e instanceof Error ? e.message : e)
      process.exit(1)
    }
  )
}
