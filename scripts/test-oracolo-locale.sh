#!/usr/bin/env bash
# Oracolo RENTRI e suite su Redis reale, in locale, con un solo comando (stessi passi del job Backend della CI).
#
#   bash scripts/test-oracolo-locale.sh
#
# Cosa fa: avvia un Redis usa e getta con scripts/ci/redis-job.sh (porta scelta dal kernel), installa le
# dipendenze della fake in tools/rentri-fake se mancano (`tools/*` non e' un workspace npm), lancia
# `npm run test:oracolo` e `npm run test:redis` in apps/backend e ferma Redis in un trap, anche se un test
# fallisce o si preme Ctrl+C. Serve Docker. Esce con il primo codice di errore diverso da zero fra le due suite.
#
# Opzioni:
#   REDIS_CI_PORT gia' impostata: usa quel Redis e NON lo avvia ne' lo ferma.
#   SALTA_INSTALL=1: non controlla le dipendenze della fake.
set -euo pipefail

RADICE="$(cd "$(dirname "$0")/.." && pwd)"
# Nome del container isolato dal job CI e da altri lanci locali.
export GITHUB_RUN_ID="locale-$$"
export GITHUB_JOB="oracolo"
GITHUB_ENV="$(mktemp)"
export GITHUB_ENV
AVVIATO=0

fine() {
  local codice=$?
  if [ "$AVVIATO" = "1" ]; then
    bash "$RADICE/scripts/ci/redis-job.sh" ferma || true
  fi
  rm -f "$GITHUB_ENV"
  exit "$codice"
}
trap fine EXIT
trap 'exit 130' INT TERM

if [ -z "${REDIS_CI_PORT:-}" ]; then
  command -v docker >/dev/null || { echo "Docker non trovato: serve per Redis." >&2; exit 1; }
  bash "$RADICE/scripts/ci/redis-job.sh" avvia
  AVVIATO=1
  REDIS_CI_PORT="$(grep -E '^REDIS_CI_PORT=' "$GITHUB_ENV" | tail -1 | cut -d= -f2)"
fi

if [ "${SALTA_INSTALL:-0}" != "1" ] && [ ! -d "$RADICE/tools/rentri-fake/node_modules" ]; then
  (cd "$RADICE/tools/rentri-fake" && npm ci --no-audit --no-fund)
fi

export NODE_ENV=test
export JWT_SECRET="${JWT_SECRET:-locale-jwt-secret-non-usato}"
export RENTRI_RATELIMIT_TEST_REDIS_HOST=127.0.0.1
export RENTRI_RATELIMIT_TEST_REDIS_PORT="$REDIS_CI_PORT"
export FATT_T18_REDIS_HOST=127.0.0.1
export FATT_T18_REDIS_PORT="$REDIS_CI_PORT"

cd "$RADICE/apps/backend"
ESITO=0
echo "== test:oracolo (Redis su 127.0.0.1:$REDIS_CI_PORT) =="
npm run test:oracolo || ESITO=$?
echo "== test:redis =="
npm run test:redis || ESITO=$?
exit "$ESITO"
