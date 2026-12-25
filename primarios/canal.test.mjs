import test from "node:test";
import assert from "node:assert/strict";
import { avisoDeAprovacao, criarCanal, emTexto, partir, pendentes, validar, vence } from "./canal.mjs";

function montar() {
  const disco = {}, enviados = [], recebidas = [{ id: "m1", type: "text", body: "antiga" }];
  const canal = criarCanal({
    ler: (n) => structuredClone(disco[n] ?? []), gravar: (n, v) => { disco[n] = structuredClone(v); }, auditar: () => {},
    ativoNoServidor: () => true,
    perguntar: async (p) => ({ blocos: [{ t: "sum", html: `resposta a <b>${p}</b>` }] }),
    chamar: async (nome, a) => (nome === "enviar_whatsapp" ? (enviados.push(a), { text: "{}" }) : { text: `DADOS\n${JSON.stringify({ mensagens: recebidas }, null, 1)}` }),
  });
  return { canal, enviados, recebidas, disco };
}

test("responde só o que chega depois de autorizar, uma vez, e só ao número autorizado", async () => {
  const { canal, enviados, recebidas } = montar();
  await canal.salvar({ ativo: true, conversas: [{ id: "c1", nome: "Eu" }] });
  await canal.ciclo(); assert.equal(enviados.length, 0);
  recebidas.push({ id: "m2", type: "text", body: "prazos?" });
  await canal.ciclo(); await canal.ciclo();
  assert.deepEqual(enviados.map((e) => [e.conversationId, e.text]), [["c1", "resposta a prazos?"]]);
});
test("automação só envia a número autorizado e roda uma vez no dia", async () => {
  const { canal, enviados, disco } = montar();
  assert.throws(() => canal.mudar({ acao: "salvar", nome: "x", pedido: "y", hora: "08:00", dias: [1], conversaId: "estranho" }), /autorizado/);
  await canal.salvar({ ativo: false, conversas: [{ id: "c1", nome: "Eu" }] });
  canal.mudar({ acao: "salvar", nome: "Resumo", pedido: "prazos", hora: "00:00", dias: [0, 1, 2, 3, 4, 5, 6], conversaId: "c1" });
  await canal.ciclo(); assert.equal(enviados.length, 0); // criada depois da hora: não dispara na criação
  disco.automacoes[0].ultimoDia = "2000-01-01";
  await canal.ciclo(); await canal.ciclo();
  assert.equal(enviados.length, 1); assert.match(enviados[0].text, /Resumo/);
});
test("horário, texto e limite de tamanho", () => {
  const a = { ativa: true, dias: [5], hora: "08:00" };
  assert.equal(vence(a, new Date(2026, 11, 25, 7, 59)), false);
  assert.equal(vence(a, new Date(2026, 11, 25, 8, 0)), true);
  assert.equal(emTexto({ blocos: [{ t: "kpis", items: [["2", "prazos"]] }, { t: "src", items: [["lm", "x"]] }] }), "• 2 — prazos");
  assert.ok(partir("palavra ".repeat(600)).every((p) => p.length <= 1000));
  assert.throws(() => validar({ nome: "a", pedido: "b", hora: "25:00", dias: [1] }, []));
});

test("cliente: só responde o que ainda espera resposta", () => {
  const m = (id, direction, createdAt) => ({ id, direction, createdAt });
  const lista = [m("a", "IN", "2026-01-01T10:00:00Z"), m("b", "OUT", "2026-01-01T10:05:00Z"), m("c", "IN", "2026-01-01T10:10:00Z"), m("d", "NOTE", "2026-01-01T10:11:00Z")];
  assert.deepEqual(pendentes(lista, "2026-01-01T09:00:00Z", []).map((x) => x.id), ["c"]);
  assert.deepEqual(pendentes(lista, "2026-01-01T10:30:00Z", []), []); // escrita antes de ligar
  assert.deepEqual(pendentes(lista, "2026-01-01T09:00:00Z", ["c"]), []);
});

test("cliente: desligado não faz nada; ligado responde uma vez, só com o que foi liberado", async () => {
  const banco = {}, enviadas = [], recebidas = [];
  const texto = (o) => ({ text: JSON.stringify(o), isError: false });
  let processos = [{ titulo: "Ação" }];
  const chamar = async (nome, a) => {
    if (nome === "atendimento_ao_cliente") return texto(a.conversationId ? { cliente: "Maria", processos } : { conversas: [{ id: "c1" }] });
    if (nome === "ler_conversa_chat") return texto({ mensagens: recebidas });
    if (nome === "enviar_whatsapp") { enviadas.push(a.text); return texto({ enviado: true }); }
    throw new Error(nome);
  };
  const canal = criarCanal({ ler: (k) => structuredClone(banco[k] ?? []), gravar: (k, v) => { banco[k] = v; }, auditar: () => {}, chamar, perguntar: async () => { throw new Error("cliente não usa o assistente do escritório"); }, responderCliente: async (p, d) => `${d.cliente}: ${p}`, ativoNoServidor: () => true });
  const chega = (id) => recebidas.push({ id, direction: "IN", type: "text", body: id, createdAt: new Date(Date.now() + 1000).toISOString() });
  chega("oi"); await canal.ciclo(); assert.deepEqual(enviadas, []);
  await canal.salvar({ ativo: false, conversas: [], clientes: true });
  await canal.ciclo(); await canal.ciclo(); assert.deepEqual(enviadas, ["Maria: oi"]);
  processos = []; chega("e agora?"); await canal.ciclo(); assert.equal(enviadas.length, 1);
});

test("aviso de aprovação no WhatsApp mostra destinatário, texto e número do pedido", () => {
  const fila = [{ id: "a", titulo: "Atualizar cliente" }, { id: "b", titulo: "Enviar WhatsApp", destino: "Para: Roberto", argumentos: { text: "Olá" } }];
  const t = avisoDeAprovacao([fila[1]], fila, true);
  for (const x of ["2. Enviar WhatsApp", "Para: Roberto", '"Olá"', "o número do pedido"]) assert.ok(t.includes(x), x);
});
