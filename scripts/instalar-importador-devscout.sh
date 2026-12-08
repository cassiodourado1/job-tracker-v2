#!/bin/bash
# Agenda a importação das candidaturas do DevScout no macOS (launchd),
# logo depois das checagens do Sol.
#
# Uso: scripts/instalar-importador-devscout.sh
#      scripts/instalar-importador-devscout.sh --remover
#
# O importador roda às 11:05, 15:05 e 18:05 — sempre 5 minutos depois de o
# Sol escrever o arquivo do dia (checagens das 11h, 15h e 18h). Ele registra
# cada candidatura pendente com POST /applications/devscout e move o arquivo
# para ~/agente-vagas/processados/. Sem arquivo pendente, não há o que
# importar — e isso não é erro.
#
# ATENÇÃO: o importador fala com a API local (127.0.0.1:3333) e NÃO a inicia
# sozinho — diferente do agente diário, que sobe a API quando ela está
# parada. Se a API estiver parada nesses horários, a importação falha, o
# arquivo fica pendente para a rodada das 9h do dia seguinte, e a proteção
# na busca continua valendo: a vaga já some de /vagas desde que o Sol
# escreve o arquivo, mesmo sem estar importada (ver
# recruiter-backend/src/job/discovery/pending-devscout-keys.ts).
#
# Se o Mac estiver dormindo no horário, o launchd roda a importação quando
# ele acordar. O importador só REGISTRA candidaturas que já foram enviadas,
# fora do app: nunca candidata, nunca envia formulário e nunca acessa o
# LinkedIn.
set -euo pipefail

LABEL="local.job-tracker.importador-devscout"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [ "${1:-}" = "--remover" ]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Importador do DevScout removido."
  exit 0
fi

if [ -n "${1:-}" ]; then
  echo "Este instalador não aceita argumentos (só --remover)."
  exit 1
fi

NODE="$(command -v node)"
# O launchd não carrega o PATH do seu shell: sem isto, npm e node somem.
PATH_FOR_AGENT="$(dirname "$NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
mkdir -p "$HOME/agente-vagas" "$HOME/Library/LaunchAgents"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$ROOT/scripts/devscout-import.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$PATH_FOR_AGENT</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>11</integer><key>Minute</key><integer>5</integer></dict>
    <dict><key>Hour</key><integer>15</integer><key>Minute</key><integer>5</integer></dict>
    <dict><key>Hour</key><integer>18</integer><key>Minute</key><integer>5</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$HOME/agente-vagas/launchd-importador-devscout.log</string>
  <key>StandardErrorPath</key><string>$HOME/agente-vagas/launchd-importador-devscout.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Importador do DevScout agendado para as 11:05, 15:05 e 18:05."
echo "As candidaturas passam a ser registradas no mesmo dia, logo depois das checagens do Sol. Para remover: $0 --remover"
echo "Se a API estiver parada nesses horários, a importação fica para a rodada das 9h — a busca continua protegida pelo arquivo pendente."
