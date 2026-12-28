"""Voz local (Kokoro, Apache 2.0). Lê um pedido JSON por linha e devolve o WAV em base64. Nada sai do computador."""
import base64, io, json, os, re, sys

import soundfile as sf
from kokoro_onnx import Kokoro

AQUI = os.path.dirname(os.path.abspath(__file__))
VOZES = {"primarias": "pf_dora", "primarios": "pm_alex"}
MESES = "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro".split()


def data(m):
    dia, mes, ano = int(m[1]), int(m[2]), m[3]
    if not (1 <= dia <= 31 and 1 <= mes <= 12):
        return m[0]
    return f"{'primeiro' if dia == 1 else dia} de {MESES[mes - 1]}" + (f" de {ano}" if ano else "")


def arrumar(t):
    """Escreve como se fala o que o sintetizador leria errado."""
    t = re.sub(r"<[^>]+>|[*_#`]", "", t)
    t = re.sub(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{4}))?\b", data, t)
    t = re.sub(r"\bDra\.", "Doutora", t)
    t = re.sub(r"\bDr\.", "Doutor", t)
    t = re.sub(r"\bnº\s*", "número ", t)
    return t


kokoro = Kokoro(os.path.join(AQUI, "kokoro-v1.0.onnx"), os.path.join(AQUI, "voices-v1.0.bin"))
print(json.dumps({"pronto": True}), flush=True)
for linha in sys.stdin:
    pedido = {}
    try:
        pedido = json.loads(linha)
        amostras, taxa = kokoro.create(arrumar(pedido["texto"]), voice=VOZES.get(pedido.get("voz"), "pf_dora"), speed=1.05, lang="pt-br")
        saida = io.BytesIO()
        sf.write(saida, amostras, taxa, format="WAV", subtype="PCM_16")
        resposta = {"id": pedido.get("id"), "wav": base64.b64encode(saida.getvalue()).decode()}
    except Exception as erro:  # o processo continua vivo para o próximo pedido
        resposta = {"id": pedido.get("id"), "erro": str(erro)}
    print(json.dumps(resposta), flush=True)
