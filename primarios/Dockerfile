# Primários no servidor. Construído a partir da raiz do repositório (ver docker-compose.primarios.yml).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-venv && rm -rf /var/lib/apt/lists/*
WORKDIR /app/primarios
# Voz Kokoro (Apache 2.0), roda no próprio servidor. Os arquivos são conferidos pelo resumo antes de entrar na imagem.
RUN mkdir -p voz && python3 -m venv voz/.venv && voz/.venv/bin/pip install --no-cache-dir kokoro-onnx==0.4.7 soundfile faster-whisper==1.2.1
RUN cd voz && base=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0 \
  && curl -fsSL -O $base/kokoro-v1.0.onnx -O $base/voices-v1.0.bin \
  && printf '%s\n' \
    "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5  kokoro-v1.0.onnx" \
    "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin" | sha256sum -c -
# Transcrição da ligação (faster-whisper "small", MIT), também no próprio servidor, com revisão e resumos fixos.
RUN mkdir voz/whisper-small && cd voz/whisper-small && base=https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120 \
  && for f in config.json model.bin tokenizer.json vocabulary.txt; do curl -fsSL -o $f $base/$f; done \
  && printf '%s\n' \
    "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828  config.json" \
    "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671  model.bin" \
    "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab  tokenizer.json" \
    "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913  vocabulary.txt" | sha256sum -c -
COPY primarios/*.mjs primarios/index.html ./
COPY primarios/voz/falar.py primarios/voz/ouvir.py voz/
COPY public/brand ../public/brand
RUN mkdir /data && chown node:node /data
USER node
# os horários marcados são os do escritório, não os do servidor (UTC)
ENV TZ=America/Sao_Paulo
ENV PRIMARIOS_HOST=0.0.0.0 PRIMARIOS_DADOS=/data PRIMARIOS_SEM_DRIVE=1
EXPOSE 3200
CMD ["node", "server.mjs"]
