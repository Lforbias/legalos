// Relatório do dia: o código busca tudo no LegalOS e escreve. A IA não escolhe, não resume e nada passa por ela.
import { randomUUID } from "node:crypto";
import { dados, vence } from "./canal.mjs";

const SECOES = ["agenda", "tarefas", "prazos", "intimacoes", "movimentacoes", "processos_novos", "mensagens"];
const dm = (ymd) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}` : "sem data");
const dia = (d) => d.toLocaleDateString("sv-SE");
const junta = (...p) => p.filter(Boolean).join(" · ");
const plural = (n, um, varios) => (n === 1 ? `1 ${um}` : `${n} ${varios}`);

/** Uma seção: { total, itens } ou { erro }. Vai até a última página. */
async function buscar(chamar, secao, desde) {
  const itens = [];
  try {
    for (let pagina = 1; pagina <= 100; pagina++) {
      const r = await chamar("relatorio_do_dia", { secao, desde, pagina });
      if (r.isError) return { erro: r.text.slice(0, 150) };
      const d = dados(r);
      if (d.sem_permissao) return { erro: "sua chave não tem permissão para isto" };
      itens.push(...d.itens);
      if (!d.tem_mais) return { total: d.total, itens };
    }
    return { total: itens.length, itens };
  } catch (e) { return { erro: e.message }; }
}

export function montarTexto(s, agora, desde) {
  const hoje = dia(agora);
  const linhas = [`*Seu dia · ${agora.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" })}*`, `Novidades desde ${new Date(desde).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`];
  const bloco = (titulo, x, linha, filtro = () => true) => {
    if (x.erro) return linhas.push("", `*${titulo}*`, `Não consegui consultar: ${x.erro}`);
    const v = x.itens.filter(filtro);
    linhas.push("", `*${titulo} (${x.total - (x.itens.length - v.length)})*`, ...(v.length ? v.map((i) => `• ${linha(i)}`) : ["Nada."]));
    if (x.total > x.itens.length) linhas.push(`… e mais ${x.total - x.itens.length}. Veja no LegalOS.`);
  };
  const compromisso = (e) => junta(`${e.hora} ${e.titulo}`, e.cliente, e.processo, e.local);
  const doDia = (f) => (s.agenda.erro ? s.agenda : { total: s.agenda.itens.filter(f).length, itens: s.agenda.itens.filter(f) });
  bloco("Agenda de hoje", doDia((e) => e.data === hoje), compromisso);
  bloco("Amanhã", doDia((e) => e.data !== hoje), compromisso);
  bloco("Tarefas em aberto", s.tarefas, (t) => junta(`${t.atrasada ? "ATRASADA " : ""}${dm(t.vencimento)} ${t.titulo}`, t.processo));
  bloco("Prazos vencidos e dos próximos 7 dias", s.prazos, (p) => junta(`${p.vencido ? "VENCIDO " : ""}${dm(p.vencimento)} ${p.titulo}${p.rascunho ? " (rascunho)" : ""}`, p.processo));
  bloco("Intimações", s.intimacoes, (i) => junta(i.titulo, i.processo, i.tribunal));
  bloco("Movimentações", s.movimentacoes, (m) => junta(m.processo, m.titulo));
  bloco("Processos novos", s.processos_novos, (p) => junta(p.titulo, p.numero));
  bloco("Mensagens no WhatsApp", s.mensagens, (m) => junta(`${m.nome} (${m.quantas})`, m.ultima));
  return linhas.join("\n");
}

/** O que é falado na ligação: contagens e o mais urgente. */
export function montarFala(s, agora) {
  const hoje = dia(agora), f = [`${agora.getHours() < 12 ? "Bom dia" : agora.getHours() < 18 ? "Boa tarde" : "Boa noite"}, aqui é o Primários.`];
  const falhou = SECOES.filter((k) => s[k].erro).length;
  if (!s.agenda.erro) {
    const h = s.agenda.itens.filter((e) => e.data === hoje);
    f.push(h.length ? `Hoje você tem ${plural(h.length, "compromisso", "compromissos")}: ${h.slice(0, 3).map((e) => `${e.hora === "dia todo" ? "o dia todo" : "às " + e.hora}, ${e.titulo.slice(0, 50)}`).join("; ")}.` : "Sua agenda de hoje está livre.");
  }
  if (!s.tarefas.erro) f.push(`${plural(s.tarefas.total, "tarefa em aberto", "tarefas em aberto")}, ${plural(s.tarefas.itens.filter((t) => t.atrasada).length, "atrasada", "atrasadas")}.`);
  if (!s.prazos.erro) { const p = s.prazos.itens[0]; f.push(p ? `${plural(s.prazos.total, "prazo", "prazos")} para olhar; o primeiro é ${p.titulo.slice(0, 50)}, dia ${dm(p.vencimento)}.` : "Nenhum prazo nos próximos sete dias."); }
  const n = (k, um, varios) => (s[k].erro ? "" : plural(s[k].total, um, varios));
  const novidades = [n("intimacoes", "intimação", "intimações"), n("movimentacoes", "movimentação", "movimentações"), n("processos_novos", "processo novo", "processos novos")].filter(Boolean);
  if (novidades.length) f.push(`${novidades.join(", ")}.`);
  if (!s.mensagens.erro && s.mensagens.total) f.push(`Mandaram mensagem: ${s.mensagens.itens.slice(0, 4).map((m) => m.nome).join(", ")}${s.mensagens.total > 4 ? " e outros" : ""}.`);
  if (falhou) f.push(`Atenção: não consegui consultar ${plural(falhou, "parte", "partes")}.`);
  f.push("O relatório completo está no seu WhatsApp.");
  return f.join(" ").slice(0, 650);
}

// enviar_whatsapp aceita até 1000 caracteres por mensagem
function partes(texto, max = 1000) {
  const v = [];
  let atual = "";
  for (const linha of texto.split("\n")) {
    if (atual && atual.length + linha.length + 1 > max) { v.push(atual); atual = ""; }
    atual += (atual ? "\n" : "") + linha.slice(0, max);
  }
  if (atual) v.push(atual);
  return v;
}

export function criarRelatorio({ ler, gravar, auditar, chamar, autorizadas, ligar, ativoNoServidor }) {
  let ocupado = false;
  const config = () => { const c = ler("relatorio"); return Array.isArray(c) ? { ativo: false, hora: "06:00", dias: [0, 1, 2, 3, 4, 5, 6], conversaId: "", ligar: true } : c; };

  function salvar(b, agora = new Date()) {
    const dias = [...new Set([].concat(b.dias ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.hora))) throw new Error("Escolha o horário.");
    if (!dias.length) throw new Error("Escolha pelo menos um dia.");
    if (!autorizadas().some((c) => c.id === b.conversaId)) throw new Error("Primeiro autorize o seu número em WhatsApp do Primários.");
    const c = { ...config(), ativo: Boolean(b.ativo), hora: b.hora, dias, conversaId: b.conversaId, ligar: Boolean(b.ligar) };
    // hora já passou hoje: começa no próximo dia marcado
    c.ultimoDia = agora.toTimeString().slice(0, 5) >= c.hora ? dia(agora) : "";
    gravar("relatorio", c);
    return c;
  }

  async function enviar(agendado = false, agora = new Date()) {
    if (ocupado) throw new Error("O relatório já está sendo montado.");
    const c = config();
    if (!autorizadas().some((x) => x.id === c.conversaId)) throw new Error("Escolha um número autorizado e salve.");
    ocupado = true;
    try {
      gravar("relatorio", { ...c, ...(agendado ? { ultimoDia: dia(agora) } : {}) });
      const desde = c.ultimoEnvio ?? new Date(agora.getTime() - 86_400_000).toISOString();
      const s = {};
      for (const k of SECOES) s[k] = await buscar(chamar, k, desde);
      const proprios = new Set(autorizadas().map((x) => x.id)); // as suas próprias mensagens não são "cliente escreveu"
      if (!s.mensagens.erro) { const v = s.mensagens.itens.filter((m) => !proprios.has(m.conversaId)); s.mensagens = { total: s.mensagens.total - (s.mensagens.itens.length - v.length), itens: v }; }
      const texto = montarTexto(s, agora, desde);
      let erro = "";
      for (const parte of partes(texto)) {
        const r = await chamar("enviar_whatsapp", { conversationId: c.conversaId, text: parte, idempotencyKey: randomUUID() });
        auditar({ ferramenta: "enviar_whatsapp", argumentos: { conversationId: c.conversaId }, regra: "relatório programado", erro: r.isError });
        if (r.isError) { erro = r.text.slice(0, 200); break; }
      }
      // ligação só perto da hora marcada: um computador ligado à tarde não deve ligar "às 6h"
      const [h, m] = c.hora.split(":").map(Number);
      const noHorario = !agendado || agora.getHours() * 60 + agora.getMinutes() - (h * 60 + m) <= 60;
      if (!erro && c.ligar && noHorario) {
        try { ligar(montarFala(s, agora), c.conversaId); } catch (e) { erro = `Enviei o texto, mas não marquei a ligação: ${e.message}`; }
      }
      const fim = { ...config(), ultima: { quando: agora.toISOString(), erro, texto: texto.slice(0, 4000) }, ...(erro ? {} : { ultimoEnvio: agora.toISOString() }) };
      gravar("relatorio", fim);
      return fim;
    } finally { ocupado = false; }
  }

  async function ciclo(agora = new Date()) {
    if (ocupado || !ativoNoServidor() || !vence({ ...config(), ativa: config().ativo }, agora)) return;
    try { await enviar(true, agora); } catch (e) { console.error("[relatorio]", e.message); }
  }

  return { config, salvar, enviar, ciclo };
}
