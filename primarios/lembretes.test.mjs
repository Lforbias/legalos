import { test } from "node:test";
import assert from "node:assert/strict";
import { criarLembretes, paraLigacao } from "./lembretes.mjs";

const wav = (n = 2400) => { const b = Buffer.alloc(44 + n * 2); b.write("RIFF"); b.write("data", 36); b.writeUInt32LE(24000, 24); return b; };
function monta(resposta) {
  const banco = {}, chamadas = [];
  const autorizadas = [{ id: "c1", nome: "Eu" }];
  const l = criarLembretes({
    ler: (n) => structuredClone(banco[n] ?? []), gravar: (n, v) => { banco[n] = v; }, auditar: () => {}, falar: async () => wav(),
    autorizadas: () => autorizadas, ativoNoServidor: () => true,
    chamar: async (nome, args) => { chamadas.push({ nome, args }); return nome === "ligar_whatsapp" ? { text: `aviso\n{"atendida":${resposta}}`, isError: false } : { text: "{}", isError: false }; },
  });
  return { l, banco, chamadas, autorizadas };
}
const em = (ms) => { const d = new Date(Date.now() + ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const HORA = 3600_000;

test("o áudio vai para 16 kHz", () => assert.equal(paraLigacao(wav(2400)).length, 3200));

test("só marca para número autorizado e horário futuro", () => {
  const { l, autorizadas } = monta(true);
  assert.throws(() => l.marcar({ quando: em(HORA), aviso: "x", conversaId: "outra" }), /autorize/);
  assert.throws(() => l.marcar({ quando: em(-HORA), aviso: "x" }), /passou/);
  autorizadas.length = 0;
  assert.throws(() => l.marcar({ quando: em(HORA), aviso: "x" }), /autorize/);
});

test("atendida na primeira vez: liga uma vez só", async () => {
  const { l, banco, chamadas } = monta(true);
  l.marcar({ quando: em(HORA), aviso: "audiência" });
  const depois = Date.now() + HORA + 60_000;
  await l.ciclo(depois); await l.ciclo(depois);
  assert.equal(chamadas.length, 1);
  assert.equal(banco.lembretes[0].situacao, "atendida");
});

test("sem atender: tenta duas vezes e escreve", async () => {
  const { l, banco, chamadas } = monta(false);
  l.marcar({ quando: em(HORA), aviso: "audiência" });
  const depois = Date.now() + HORA + 30_000;
  await l.ciclo(depois); await l.ciclo(depois + 10 * 60_000);
  assert.deepEqual(chamadas.map((c) => c.nome), ["ligar_whatsapp", "ligar_whatsapp", "enviar_whatsapp"]);
  assert.equal(banco.lembretes[0].situacao, "avisada por texto");
});

test("muito atrasada ou número retirado: não liga", async () => {
  const a = monta(true);
  a.l.marcar({ quando: em(HORA), aviso: "x" });
  await a.l.ciclo(Date.now() + 4 * HORA);
  assert.deepEqual(a.chamadas.map((c) => c.nome), ["enviar_whatsapp"]);
  const b = monta(true);
  b.l.marcar({ quando: em(HORA), aviso: "x" });
  b.autorizadas.length = 0;
  await b.l.ciclo(Date.now() + HORA + 60_000);
  assert.equal(b.chamadas.length, 0);
});

test("conversa: ouve, responde e desliga na despedida", async () => {
  const banco = {}, chamadas = [], perguntas = [], ditos = ["quais prazos vencem hoje", "tchau"];
  const l = criarLembretes({
    ler: (n) => structuredClone(banco[n] ?? []), gravar: (n, v) => { banco[n] = v; }, auditar: () => {}, falar: async () => wav(),
    autorizadas: () => [{ id: "c1", nome: "Eu" }], ativoNoServidor: () => true,
    transcrever: async () => ditos.shift(), responder: async (t, c) => { perguntas.push([t, c]); return "Nenhum prazo hoje."; },
    chamar: async (nome, args) => { chamadas.push({ nome, args }); return { text: '{"atendida":true,"encerrada":false,"ligacaoId":"x"}', audio: "AAAA", isError: false }; },
  });
  l.marcar({ quando: em(HORA), aviso: "audiência" });
  await l.ciclo(Date.now() + HORA + 30_000);
  assert.deepEqual(chamadas.map((c) => [c.nome, Boolean(c.args.encerrar)]), [["ligar_whatsapp", false], ["falar_na_ligacao", false], ["falar_na_ligacao", true]]);
  assert.deepEqual(perguntas, [["quais prazos vencem hoje", "c1"]]);
  assert.equal(banco.lembretes[0].situacao, "atendida");
  assert.equal(banco.lembretes[0].conversa.length, 2);
});
