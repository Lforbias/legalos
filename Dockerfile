# LegalOS — imagem de produção (multi-estágio). NÃO foi testada no ambiente de desenvolvimento do assistente
# (sem Docker lá); faça o primeiro build e o teste de fumaça descritos em docs/producao.md.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm install --legacy-peer-deps --no-audit --no-fund

FROM deps AS build
COPY . .
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
# DATABASE_URL de mentira só para o build (nenhuma conexão é feita); o real vem do compose em tempo de execução.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate && DATABASE_URL="postgresql://build:build@localhost:5432/build" NODE_OPTIONS=--max-old-space-size=6144 npx next build

# Estágio para aplicar migrações (precisa de tsx e do código): docker compose run --rm migrate
FROM build AS migrate
CMD ["npx", "tsx", "scripts/migrate.ts"]

# Base do app (pacotes e usuário `legalos`). Fica antes do robô, que copia daqui o uid/gid do dono dos arquivos.
FROM node:22-bookworm-slim AS runner-base
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 STORAGE_DIR=/data/storage
# OCR e leitura de PDF (Fase 8b): tesseract + poppler. Sem eles a extração de texto de PDF/imagem fica indisponível.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tesseract-ocr tesseract-ocr-por tesseract-ocr-eng poppler-utils \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd -r legalos && useradd -r -g legalos -d /app legalos \
  && mkdir -p /data/storage && chown -R legalos:legalos /data

# Robô dos portais dos tribunais (worker + Chromium). Imagem separada: o app não carrega navegador.
#   docker compose --profile robot build robot && docker compose --profile robot up -d robot
FROM deps AS robot
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright HOME=/tmp STORAGE_DIR=/data/storage
RUN npx playwright-core install --with-deps chromium && rm -rf /var/lib/apt/lists/*
# O robô grava anexos no mesmo volume do app, que cria arquivos 0600 e pastas 0700: precisa do MESMO uid/gid do `legalos`.
# O uid do app não muda (os arquivos do volume já são dele); -o aceita um número que já exista nesta imagem.
COPY --from=runner-base /etc/passwd /tmp/app-passwd
RUN uid="$(awk -F: '$1=="legalos"{print $3}' /tmp/app-passwd)" && gid="$(awk -F: '$1=="legalos"{print $4}' /tmp/app-passwd)" \
  && test -n "$uid" && test -n "$gid" && rm /tmp/app-passwd \
  && groupadd -r -o -g "$gid" robot && useradd -r -o -u "$uid" -g "$gid" -M -d /tmp robot \
  && mkdir -p /data/storage && chown -R robot:robot /data && chmod -R a+rX /ms-playwright
COPY --chown=robot:robot . .
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate
USER robot
# node direto (sem o processo do tsx no meio): o SIGTERM do deploy chega ao worker e ele devolve os trabalhos à fila
CMD ["node", "--import", "tsx", "scripts/robot-worker.ts"]

FROM runner-base AS runner
COPY --from=build --chown=legalos:legalos /app/.next/standalone ./
COPY --from=build --chown=legalos:legalos /app/.next/static ./.next/static
COPY --from=build --chown=legalos:legalos /app/public ./public
USER legalos
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
