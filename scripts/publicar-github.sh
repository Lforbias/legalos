#!/usr/bin/env bash
# Publica no GitHub a versão local do LegalOS (beta TJSP/eproc) como BRANCH + Pull Request. Não mexe no main.
#   bash scripts/publicar-github.sh
set -u
cd "$(dirname "$0")/.."
BRANCH="$(git branch --show-current)"
[ -n "$BRANCH" ] && [ "$BRANCH" != "main" ] || { echo "Você está no main (ou sem branch). Rode: git checkout -b beta/eproc-tjsp"; exit 1; }
echo "Branch: $BRANCH"

echo "1/4 Verificando tipos (pode levar 1–3 min)…"
if ! npx tsc --noEmit; then echo; echo "✘ Erros de tipo acima. Copie e mande para o Claude. Nada foi publicado."; exit 1; fi
echo "2/4 Lint…"
npx eslint . >/tmp/legalos-lint.txt 2>&1 && echo "  ok" || { echo "  ⚠ lint com avisos/erros (ver /tmp/legalos-lint.txt) — seguindo com a publicação"; tail -5 /tmp/legalos-lint.txt; }

echo "3/4 Preparando o commit (sem segredos e sem lixo local)…"
# wiap/ é um repositório git separado (projeto WIAP); não entra neste commit.
git add -A -- . ':(exclude)wiap' || { echo "✘ Falha ao preparar os arquivos. Nada foi publicado."; exit 1; }
# Nunca publicar: cópias/dumps, configurações locais, arquivos vazios acidentais e capturas de portal.
git reset -q -- repomix-output.xml .claude/settings.local.json .backup-comercial-8.0 portal-recon-output "legalos@2.0.0" tsx 2>/dev/null
git ls-files -z --cached | tr '\0' '\n' | grep -E '(^|/)\.DS_Store$' | while read -r f; do git reset -q -- "$f"; done
# Trava de segurança: nada de .env, chaves ou certificados no commit.
if git diff --cached --name-only | grep -iE '(^|/)\.env($|\.)|\.pfx$|\.p12$|\.pem$|\.key$|ssh-copy-id|id_rsa|id_ed25519' | grep -v '\.env\.example$'; then
  echo "✘ Arquivo sensível no commit (acima). Nada foi publicado."; git reset -q; exit 1
fi
echo "  $(git diff --cached --name-only | wc -l | tr -d ' ') arquivo(s) no commit"
if git diff --cached --quiet; then
  echo "  (nada novo para commitar)"
else
  git commit -q -m "Beta TJSP/eproc: motor único do cofre (login A1+TOTP, acervo, sincronização por processo e em lote)

- Sincronização de processo pelo robô do LegalOS (SYNC_CASE), reaproveitando a captura validada no Box Lab
- Sincronizar todos (um login por lote), ponto de sincronização em eproc_case_sync_states
- Acervo casa processos existentes pelo CNJ (dígitos) e os vincula ao eproc
- QR de exportação do Google Authenticator aceito no cofre
- Ficha do processo completada com vara/classe/situação/distribuição (só campos vazios)
- Correção do __name no evaluate da paginação do acervo
- Diagnósticos: scripts/diag-eproc.ts e scripts/diag-juridico.ts; roteiro docs/BETA-EPROC-RUNBOOK.md" || { echo "✘ O commit falhou. Nada foi publicado."; exit 1; }
fi

echo "4/4 Enviando para o GitHub…"
git push -u origin "$BRANCH" || { echo "✘ O push falhou (login do GitHub?). Rode 'gh auth login' ou configure o token e tente de novo."; exit 1; }
if command -v gh >/dev/null 2>&1; then
  gh pr create --base main --head "$BRANCH" --draft --title "Beta TJSP/eproc — conexão, acervo e sincronização pelo cofre" \
    --body "Beta validado localmente contra o TJSP (login A1+TOTP, acervo 87 processos, sincronização 59 eventos/32 documentos). Ver docs/BETA-EPROC-RUNBOOK.md. Pendente: teste no VPS (IP Brasil, headless) e suíte completa." 2>/dev/null \
    || echo "  PR já existe ou o gh não está logado."
fi
echo
echo "✔ Publicado: $(git log -1 --format='%h %s' | cut -c1-80)"
echo "  Pull Request: https://github.com/Lforbias/legalos/compare/main...$BRANCH"
