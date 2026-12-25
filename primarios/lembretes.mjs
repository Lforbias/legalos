// Ligações marcadas: na hora, o Primários liga pelo WhatsApp e fala o aviso. Sem atender: tenta mais uma vez e escreve.
import { randomUUID } from "node:crypto";
import { dados } from "./canal.mjs";

const ESPERA_MS = 2 * 60_000, ATRASO_MS = 60 * 60_000, TENTATIVAS = 2, MAX_PCM = 16_000 * 2 * 40;
const quandoTexto = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** WAV da voz (16 bits, mono) → PCM 16 kHz, o formato da ligação. */
export function paraLigacao(wav) {
  const taxa = wav.readUInt32LE(24), ini = wav.indexOf("data") + 8;
  const n = Math.floor((wav.length - ini) / 2), m = Math.floor((n * 16000) / taxa), out = Buffer.alloc(m * 2);
  for (let i = 0; i < m; i++) {
    const x = (i * taxa) / 16000, a = Math.floor(x), b = Math.min(a + 1, n - 1);
    out.writeInt16LE(Math.round(wav.readInt16LE(ini + a * 2) * (1 - (x - a)) + wav.readInt16LE(ini + b * 2) * (x - a)), i * 2);
  }
  return out.subarray(0, MAX_PCM);
}

const DESPEDIDA = /\b(tchau|pode desligar|desliga|at[eé] (mais|logo)|era s[oó] isso|s[oó] isso mesmo|encerra(r)? a liga[cç][aã]o)\b/i;
const MAX_FALAS = 12;

export function criarLembretes({ ler, gravar, auditar, chamar, falar, transcrever, responder, autorizadas, ativoNoServidor }) {
  let ocupado = false;
  const mudar = (id, campos) => { const v = ler("lembretes"); const x = v.find((l) => l.id === id); if (x) Object.assign(x, campos); gravar("lembretes", v); };
  const abertas = () => ler("lembretes").filter((l) => l.situacao === "marcada" || l.situacao === "ligando");

  /** `conversaId`: de onde veio o pedido; pelo site, vale o primeiro número autorizado. */
  function marcar({ quando, aviso, conversaId, fala }, agora = new Date()) {
    const numeros = autorizadas();
    const destino = numeros.find((c) => c.id === conversaId) ?? (conversaId ? null : numeros[0]);
    if (!destino) throw new Error("Primeiro autorize o seu número em Automações → WhatsApp do Primários.");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(quando))) throw new Error("Diga o dia e a hora (AAAA-MM-DDTHH:MM).");
    const t = new Date(quando);
    if (Number.isNaN(t.getTime()) || t.getTime() < agora.getTime() - 60_000) throw new Error("Esse horário já passou.");
    if (t.getTime() - agora.getTime() > 366 * 86_400_000) throw new Error("Marque para no máximo um ano à frente.");
    const texto = String(aviso ?? "").trim().slice(0, 300);
    if (!texto) throw new Error("Diga o que devo avisar.");
    if (abertas().length >= 30) throw new Error("Já há 30 ligações marcadas. Cancele alguma antes.");
    const item = { id: randomUUID(), quando: t.toISOString(), proxima: t.toISOString(), aviso: texto, conversaId: destino.id, para: destino.nome, situacao: "marcada", tentativas: 0, ...(fala ? { fala: String(fala).slice(0, 650) } : {}) };
    gravar("lembretes", [...ler("lembretes").slice(-200), item]);
    return item;
  }

  function cancelar(id) {
    const x = ler("lembretes").find((l) => l.id === id);
    if (!x || x.situacao !== "marcada") throw new Error("Essa ligação não está mais marcada.");
    mudar(id, { situacao: "cancelada" });
  }

  async function escrever(l, motivo) {
    const r = await chamar("enviar_whatsapp", { conversationId: l.conversaId, text: `*Lembrete das ${quandoTexto(l.quando)}*\n${l.aviso}\n\n(${motivo})`, idempotencyKey: randomUUID() });
    auditar({ ferramenta: "enviar_whatsapp", argumentos: { conversationId: l.conversaId }, regra: "lembrete marcado", erro: r.isError });
    mudar(l.id, r.isError ? { situacao: "falhou", erro: r.text.slice(0, 200) } : { situacao: "avisada por texto", erro: motivo });
  }

  const som = async (texto) => paraLigacao(await falar(texto)).toString("base64");

  /** Depois do aviso: ouve, responde e repete até a pessoa se despedir ou ficar em silêncio. Guarda só o texto. */
  async function conversar(l, primeira) {
    const conversa = [];
    let r = primeira, ligacaoId = dados(primeira).ligacaoId, silencios = 0;
    for (let i = 0; i < MAX_FALAS; i++) {
      if (dados(r).encerrada) break;
      let fala, encerrar = i === MAX_FALAS - 1;
      try {
        const dito = r.audio ? (await transcrever(r.audio)).trim() : "";
        if (!dito) {
          encerrar ||= ++silencios >= 2;
          fala = encerrar ? "Não estou ouvindo. Vou desligar. Até mais." : "Não ouvi. Pode repetir?";
        } else if (DESPEDIDA.test(dito)) {
          conversa.push({ voce: dito });
          encerrar = true;
          fala = "Combinado. Até mais.";
        } else {
          silencios = 0;
          fala = await responder(dito, l.conversaId);
          conversa.push({ voce: dito, primarios: fala });
          mudar(l.id, { conversa });
        }
      } catch (e) {
        console.error("[ligacao]", e.message);
        fala = "Tive um problema para continuar. Vou desligar; fale comigo pelo WhatsApp.";
        encerrar = true;
      }
      r = await chamar("falar_na_ligacao", { ligacaoId, audio: await som(fala), encerrar, idempotencyKey: randomUUID() }, 150_000);
      if (r.isError || encerrar) break;
    }
    mudar(l.id, { conversa });
  }

  async function executar(l, agora) {
    if (!autorizadas().some((c) => c.id === l.conversaId)) return mudar(l.id, { situacao: "cancelada", erro: "o número deixou de ser autorizado" });
    if (l.situacao === "ligando") return escrever(l, "o Primários reiniciou durante a ligação");
    if (!l.tentativas && agora - Date.parse(l.quando) > ATRASO_MS) return escrever(l, "o Primários estava desligado no horário");
    const tentativas = l.tentativas + 1;
    mudar(l.id, { situacao: "ligando", tentativas }); // marca antes: nunca liga duas vezes pela mesma tentativa
    let falha = "não atendeu";
    try {
      const convite = transcrever ? " Pode me responder, ou dizer tchau para desligar." : "";
      const audio = await som(`${l.fala ?? `Olá, aqui é o Primários. Você pediu para eu ligar e lembrar: ${l.aviso}.`}${convite}`);
      const r = await chamar("ligar_whatsapp", { conversationId: l.conversaId, audio, ...(transcrever ? { conversar: true } : {}), idempotencyKey: randomUUID() }, 150_000);
      auditar({ ferramenta: "ligar_whatsapp", argumentos: { conversationId: l.conversaId }, regra: "lembrete marcado", erro: r.isError });
      if (r.isError) falha = r.text.slice(0, 200);
      else if (dados(r).atendida) {
        mudar(l.id, { situacao: "atendida", erro: "" });
        // atendida já cumpriu o aviso: uma falha na conversa não faz ligar de novo
        if (transcrever) await conversar(l, r).catch((e) => mudar(l.id, { erro: `a conversa caiu: ${e.message}`.slice(0, 200) }));
        return;
      }
    } catch (e) { falha = e.message; }
    if (tentativas < TENTATIVAS) return mudar(l.id, { situacao: "marcada", proxima: new Date(Date.now() + ESPERA_MS).toISOString(), erro: falha });
    return escrever(l, falha === "não atendeu" ? "liguei duas vezes e você não atendeu" : `não consegui ligar: ${falha}`);
  }

  async function ciclo(agora = Date.now()) {
    if (ocupado || !ativoNoServidor()) return;
    ocupado = true;
    try {
      for (const l of abertas().filter((x) => Date.parse(x.proxima) <= agora)) await executar(l, agora);
    } catch (e) { console.error("[lembretes]", e.message); }
    finally { ocupado = false; }
  }

  return { marcar, cancelar, ciclo, abertas, listar: () => ({ itens: ler("lembretes").slice(-30).reverse() }) };
}
