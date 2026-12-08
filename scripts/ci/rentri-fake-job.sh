#!/usr/bin/env bash
# Fake RENTRI (tools/rentri-fake, l'oracolo di conformita') per il job E2E della CI: un solo processo
# Node, nessun container. Porta scelta dal kernel (scripts/ci/porta-libera.sh), come gli altri servizi
# di collaudo, quindi nessuna collisione fra run parallele sullo stesso runner (rete host).
#
# `tools/*` non e' un workspace npm: la fake ha il suo `npm ci` e il suo `build` (tsc -> dist/). Si
# avvia da dist/ e non con ts-node: meno RAM e nessun compilatore a runtime. Dal repository la fake si
# fida della CA di prova fissa in test/fixture/ec (e' il materiale che la CI carica come credenziale
# del tenant di collaudo, vedi e2e/scripts/prepara-rentri.ts): non e' un confine di sicurezza, ascolta
# solo su 127.0.0.1.
#
# Uso:
#   bash scripts/ci/rentri-fake-job.sh avvia   -> esporta E2E_RENTRI_FAKE_URL su $GITHUB_ENV
#   bash scripts/ci/rentri-fake-job.sh ferma   -> termina il processo (if: always())
set -euo pipefail

SUFFISSO="${GITHUB_RUN_ID:-locale}-${GITHUB_JOB:-job}"
PID_FILE="/tmp/rentri-fake-${SUFFISSO}.pid"
LOG_FILE="/tmp/rentri-fake-${SUFFISSO}.log"
RADICE="$(cd "$(dirname "$0")/../.." && pwd)"
# Uso locale senza runner: nessun $GITHUB_ENV, se ne usa uno temporaneo.
GITHUB_ENV="${GITHUB_ENV:-$(mktemp)}"
export GITHUB_ENV

case "${1:-}" in
  avvia)
    # RENTRI_FAKE_PORT: porta fissa solo per l'uso locale (la CI la chiede al kernel).
    if [ -n "${RENTRI_FAKE_PORT:-}" ]; then
      echo "RENTRI_FAKE_PORT=${RENTRI_FAKE_PORT}" >> "$GITHUB_ENV"
    else
      bash "$RADICE/scripts/ci/porta-libera.sh" RENTRI_FAKE_PORT
    fi
    PORTA=$(grep -E '^RENTRI_FAKE_PORT=' "$GITHUB_ENV" | tail -1 | cut -d= -f2)
    cd "$RADICE/tools/rentri-fake"
    npm ci --no-audit --no-fund
    npm run build
    # Il server ascolta su 0.0.0.0 (server.ts): in CI e' un processo su un runner in rete host, ma la
    # porta e' scelta dal kernel e vive solo per il job. Il backend e Playwright lo raggiungono su 127.0.0.1.
    # Ente automatico: nessun test conclude a mano le transazioni delle operazioni (hash, firma, quantita',
    # annullamento...), quindi senza questo il backend aspetta 30 giri di polling e si arrende.
    # Autorizzazione automatica: l'utente che conferma subito sul telefono. Senza, ogni operazione con firma
    # remota aspettava la conferma per i 20 s di ATTESA_MASSIMA_INVOCAZIONE_MS (diagnosi F.4, pila 6: 20,2 s
    # contro 2,3 s misurati su un annullamento). Le spec dell'attesa la spengono per la loro durata.
    RENTRI_FAKE_COMPLETAMENTO_AUTOMATICO=1 RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA=1 PORT="$PORTA" \
      nohup node dist/server.js > "$LOG_FILE" 2>&1 &
    echo $! > "$PID_FILE"
    for i in $(seq 1 30); do
      if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORTA}/__salute" || true)" = "200" ]; then
        echo "rentri-fake pronta su 127.0.0.1:${PORTA} dopo ${i}s"
        echo "E2E_RENTRI_FAKE_URL=http://127.0.0.1:${PORTA}" >> "$GITHUB_ENV"
        exit 0
      fi
      sleep 1
    done
    echo "::error::rentri-fake non raggiungibile su 127.0.0.1:${PORTA} dopo 30s."
    cat "$LOG_FILE" || true
    exit 1
    ;;
  ferma)
    if [ -f "$PID_FILE" ]; then kill "$(cat "$PID_FILE")" 2>/dev/null || true; fi
    ;;
  *)
    echo "uso: $0 avvia|ferma" >&2
    exit 2
    ;;
esac
