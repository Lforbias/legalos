"""Transcrição local (faster-whisper, MIT). Um pedido JSON por linha, com PCM 16 kHz em base64. Nada é gravado nem sai do computador."""
import base64, json, os, sys

import numpy as np
from faster_whisper import WhisperModel

AQUI = os.path.dirname(os.path.abspath(__file__))
modelo = WhisperModel(os.path.join(AQUI, "whisper-small"), device="cpu", compute_type="int8")
print(json.dumps({"pronto": True}), flush=True)
for linha in sys.stdin:
    pedido = {}
    try:
        pedido = json.loads(linha)
        som = np.frombuffer(base64.b64decode(pedido["pcm"]), dtype=np.int16).astype(np.float32) / 32768
        trechos, _ = modelo.transcribe(som, language="pt", vad_filter=True, beam_size=2, condition_on_previous_text=False,
                                       initial_prompt="Ligação de um escritório de advocacia: prazo, audiência, processo, tarefa, cliente, Primários.")
        resposta = {"id": pedido.get("id"), "texto": " ".join(t.text.strip() for t in trechos).strip()}
    except Exception as erro:
        resposta = {"id": pedido.get("id"), "erro": str(erro)}
    print(json.dumps(resposta), flush=True)
