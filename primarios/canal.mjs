// WhatsApp do Primários e automações com hora marcada.
// Número autorizado segue as mesmas regras do site; automação só consulta; cliente só ouve sobre o próprio processo.
import { randomUUID } from "node:crypto";

export const dados = (r) => JSON.parse(r.text.slice(Math.max(0, r.text.search(/^[\[{]/m))));
const limpo = (h) => String(h ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/?[a-z][^>]*>/gi, "");
const L = (x) => (Array.isArray(x) ? x : []);

/** Transforma os blocos da tela em texto de WhatsApp. */
export function emTexto(saida) {
  const partes = L(saida.blocos).map((b) => {
    const titulo = b.ttl ? `*${b.ttl}*\n` : "";
    if (b.t === "sum" || b.t === "ins") return limpo(b.html);
    if (b.t === "kpis") return titulo + L(b.items).map((i) => `• ${i[0]} — ${i[1]}`).join("\n");
    if (b.t === "alerts") return titulo + L(b.items).map((i) => `• ${[i[1], i[2], i[3]].filter(Boolean).join(" · ")}`).join("\n");
    if (b.t === "pcard") return [`*${b.name}*`, b.sub, ...L(b.rows).map((r) => `${r[0]}: ${r[1]}`)].filter(Boolean).join("\n");
    if (b.t === "docs") return titulo + L(b.items).map((i) => `• ${i[1]}`).join("\n");
    if (b.t === "tl") return titulo + L(b.items).map((i) => `• ${i[0]} — ${i[1]}`).join("\n");
    return "";
  }).filter(Boolean);
  return partes.join("\n\n").trim() || String(saida.fala ?? "").trim();
}

/** Quebra em mensagens de até 1000 caracteres, de preferência no fim de uma linha. */
export function partir(texto, max = 1000) {
  const v = []; let t = texto.trim();
  while (t.length > max && v.length < 4) { let i = t.lastIndexOf("\n", max); if (i < max / 2) i = t.lastIndexOf(" ", max); if (i < 1) i = max; v.push(t.slice(0, i).trim()); t = t.slice(i).trim(); }
  if (t) v.push(t.slice(0, max));
  return v;
}

const dia = (d) => d.toLocaleDateString("sv-SE");
const hora = (d) => d.toTimeString().slice(0, 5);
export const vence = (a, agora) => a.ativa && a.dias.includes(agora.getDay()) && hora(agora) >= a.hora && a.ultimoDia !== dia(agora);

export function validar(a, autorizadas) {
  const nome = String(a.nome ?? "").trim().slice(0, 80), pedido = String(a.pedido ?? "").trim().slice(0, 800);
  const dias = [...new Set(L(a.dias).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
  if (!nome || !pedido) throw new Error("Dê um nome e diga o que a automação deve fazer.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.hora))) throw new Error("Escolha o horário.");
  if (!dias.length) throw new Error("Escolha pelo menos um dia.");
  const conversaId = String(a.conversaId ?? "");
  if (conversaId && !autorizadas.some((c) => c.id === conversaId)) throw new Error("Só dá para enviar a um número autorizado.");
  return { nome, pedido, hora: a.hora, dias, conversaId };
}

/** Mensagens do cliente que ainda esperam resposta: as que vieram depois da última enviada pelo escritório e depois de ligar. */
export function pendentes(mensagens, desde, vistos) {
  const ultimaSaida = mensagens.map((m) => m.direction).lastIndexOf("OUT");
  return mensagens.slice(ultimaSaida + 1).filter((m) => m.direction === "IN" && m.createdAt >= desde && !vistos.includes(m.id));
}

/** No WhatsApp a pessoa não vê os cartões: o aviso diz o quê, para quem e o texto, com o número de cada pedido. */
export function avisoDeAprovacao(novos, pendentesDaFila, temCodigo) {
  const linhas = novos.map((p) => {
    const n = pendentesDaFila.findIndex((x) => x.id === p.id) + 1;
    const texto = p.argumentos?.text ? `\nTexto: "${p.argumentos.text}"` : "";
    return `${n}. ${p.titulo}${p.destino ? ` · ${p.destino}` : ""}${texto}`;
  });
  const exemplo = pendentesDaFila.length > 1 ? "aprovar, o número do pedido e o seu código" : "aprovar e o seu código";
  return `Ainda NÃO foi feito, aguarda sua aprovação:\n${linhas.join("\n")}\n${temCodigo ? `Responda ${exemplo}, ou use a tela Aprovações do site.` : "Aprove na tela Aprovações do site."}`;
}

export function criarCanal({ ler, gravar, auditar, chamar, perguntar, responderCliente, ativoNoServidor }) {
  const config = () => { const c = ler("canal"); return Array.isArray(c) ? { ativo: false, conversas: [], vistos: {}, enviadas: [] } : c; };
  const automacoes = () => ler("automacoes");
  let erro = "", ocupado = false;

  async function mensagens(conversaId) {
    const r = await chamar("ler_conversa_chat", { id: conversaId, direction: "IN", limit: 10 });
    if (r.isError) throw new Error(r.text.slice(0, 200));
    return L(dados(r).mensagens);
  }
  async function enviar(conversaId, texto, cliente = false) {
    if (!cliente && !config().conversas.some((c) => c.id === conversaId)) throw new Error("Este número não está autorizado.");
    for (const parte of partir(texto)) {
      const r = await chamar("enviar_whatsapp", { conversationId: conversaId, text: parte, idempotencyKey: randomUUID() });
      auditar({ ferramenta: "enviar_whatsapp", argumentos: { conversationId: conversaId }, regra: cliente ? "atendimento ao cliente" : "canal autorizado", erro: r.isError });
      if (r.isError) throw new Error(r.text.slice(0, 200));
    }
  }

  /** Autoriza os números. O que já estava na conversa é marcado como lido: só responde ao que chegar depois. */
  async function salvar({ ativo, conversas, clientes }) {
    const c = config(); const vistos = {};
    const escolhidas = L(conversas).slice(0, 5).map((x) => ({ id: String(x.id), nome: String(x.nome ?? "").slice(0, 80) }));
    for (const x of escolhidas) vistos[x.id] = c.ativo && c.vistos?.[x.id] ? c.vistos[x.id] : (await mensagens(x.id)).map((m) => m.id);
    const atender = clientes === undefined ? Boolean(c.clientes) : Boolean(clientes);
    // ligar agora não responde o que o cliente já tinha escrito antes
    gravar("canal", { ...c, ativo: Boolean(ativo) && escolhidas.length > 0, conversas: escolhidas, vistos, clientes: atender, clientesDesde: atender && c.clientes ? c.clientesDesde : new Date().toISOString() });
    erro = "";
    return estado();
  }
  const estado = () => { const c = config(); return { ativo: c.ativo, conversas: c.conversas, clientes: Boolean(c.clientes), erro }; };

  async function textoDe(m) {
    if (m.type !== "audio") return String(m.body ?? "").trim();
    const t = await chamar("transcrever_audio_chat", { messageId: m.id });
    return t.isError ? "" : String(dados(t).transcricao ?? "").trim();
  }

  /** Cliente vinculado: responde só sobre o processo dele. Sem processo compartilhado, deixa para a equipe. */
  async function atenderClientes() {
    if (!config().clientes) return;
    const r = await chamar("atendimento_ao_cliente", {});
    if (r.isError) throw new Error(r.text.slice(0, 200));
    for (const { id } of L(dados(r).conversas)) {
      if (config().conversas.some((c) => c.id === id)) continue; // número da própria pessoa: vale o outro caminho
      const lidas = await chamar("ler_conversa_chat", { id, direction: "ALL", limit: 20 });
      if (lidas.isError) continue;
      const atual = config(); const vistos = L(atual.vistosClientes);
      const novas = pendentes(L(dados(lidas).mensagens), atual.clientesDesde, vistos);
      if (!novas.length) continue;
      atual.vistosClientes = [...vistos, ...novas.map((m) => m.id)].slice(-1000); // marca antes: nunca responde duas vezes
      atual.porCliente = L(atual.porCliente).filter((e) => Date.now() - e.t < 3600_000);
      const cheio = atual.porCliente.filter((e) => e.id === id).length >= 10;
      if (!cheio) atual.porCliente.push({ id, t: Date.now() });
      gravar("canal", atual);
      if (cheio) { erro = "Um cliente passou de 10 respostas na hora; ficou para a equipe."; continue; }
      const info = await chamar("atendimento_ao_cliente", { conversationId: id });
      if (info.isError) continue;
      const liberado = dados(info);
      if (!L(liberado.processos).length) continue;
      const pergunta = (await Promise.all(novas.map(textoDe))).filter(Boolean).join("\n").slice(0, 1000);
      if (!pergunta) continue;
      try { await enviar(id, await responderCliente(pergunta, liberado), true); erro = ""; }
      catch (e) { erro = e.message; } // sem resposta automática de erro para cliente: a equipe vê a conversa
    }
  }

  async function atender() {
    const c = config();
    if (!c.ativo) return;
    for (const conversa of c.conversas) {
      for (const m of (await mensagens(conversa.id)).filter((x) => !(config().vistos[conversa.id] ?? []).includes(x.id))) {
        const atual = config();
        atual.vistos[conversa.id] = [...(atual.vistos[conversa.id] ?? []), m.id].slice(-200); // marca antes: nunca responde duas vezes
        // trava contra conversa em laço (outro robô do lado de lá)
        atual.enviadas = L(atual.enviadas).filter((t) => Date.now() - t < 3600_000);
        const cheio = atual.enviadas.length >= 30;
        if (!cheio) atual.enviadas.push(Date.now());
        gravar("canal", atual);
        if (cheio) { erro = "Limite de 30 respostas por hora atingido."; continue; }
        const pergunta = await textoDe(m);
        if (!pergunta) { await enviar(conversa.id, "Não consegui ler essa mensagem. Pode escrever?"); continue; }
        try { await enviar(conversa.id, emTexto(await perguntar(pergunta.slice(0, 1000), `whats:${conversa.id}`))); erro = ""; }
        catch (e) { erro = e.message; await enviar(conversa.id, "Não consegui responder agora. Tente de novo em instantes.").catch(() => {}); }
      }
    }
  }

  async function rodar(id, agendada) {
    const gravarUma = (mudar) => { const v = automacoes(); const a = v.find((x) => x.id === id); if (a) mudar(a); gravar("automacoes", v); return a; };
    const a = gravarUma((x) => { if (agendada) x.ultimoDia = dia(new Date()); });
    if (!a) throw new Error("Automação não encontrada.");
    let texto = "", falha = "";
    try {
      texto = emTexto(await perguntar(a.pedido, `auto:${id}`, true));
      if (a.conversaId) await enviar(a.conversaId, `*${a.nome}*\n\n${texto}`);
    } catch (e) { falha = e.message; }
    return gravarUma((x) => { x.ultima = { quando: new Date().toISOString(), texto: texto.slice(0, 3000), erro: falha }; });
  }

  function mudar(b) {
    let v = automacoes();
    if (b.acao === "salvar") {
      const a = { id: randomUUID(), ativa: true, ...validar(b, config().conversas) };
      const agora = new Date(); if (hora(agora) >= a.hora) a.ultimoDia = dia(agora); // hora já passou hoje: começa no próximo dia marcado
      v.push(a);
    } else if (b.acao === "apagar") v = v.filter((a) => a.id !== b.id);
    else if (b.acao === "alternar") v.forEach((a) => { if (a.id === b.id) a.ativa = !a.ativa; });
    else throw new Error("ação desconhecida");
    gravar("automacoes", v);
    return { itens: v };
  }

  async function ciclo() {
    if (ocupado || !ativoNoServidor()) return;
    ocupado = true;
    try {
      for (const a of automacoes().filter((x) => vence(x, new Date()))) await rodar(a.id, true);
      await atender();
      await atenderClientes();
    } catch (e) { erro = e.message; console.error("[canal]", e.message); }
    finally { ocupado = false; }
  }
  return { ciclo, salvar, estado, rodar, mudar, listar: () => ({ itens: automacoes() }) };
}
