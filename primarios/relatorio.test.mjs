import { test } from "node:test";
import assert from "node:assert/strict";
import { criarRelatorio } from "./relatorio.mjs";

function monta({ falha } = {}) {
  const banco = {}, enviadas = [], ligacoes = [];
  const r = criarRelatorio({
    ler: (n) => structuredClone(banco[n] ?? []), gravar: (n, v) => { banco[n] = v; }, auditar: () => {}, ativoNoServidor: () => true,
    autorizadas: () => [{ id: "eu", nome: "Eu" }], ligar: (fala) => ligacoes.push(fala),
    chamar: async (nome, a) => {
      if (nome === "enviar_whatsapp") { enviadas.push(a.text); return { text: "{}", isError: false }; }
      if (a.secao === falha) return { text: "sem acesso", isError: true };
      const itens = a.secao === "tarefas" ? Array.from({ length: a.pagina === 1 ? 40 : 5 }, (_, i) => ({ titulo: `T${a.pagina}-${i}`, vencimento: "2026-12-20", atrasada: true }))
        : a.secao === "mensagens" ? [{ conversaId: "eu", nome: "Eu mesmo", quantas: 1, ultima: "x" }, { conversaId: "c2", nome: "Cliente", quantas: 2, ultima: "oi" }] : [];
      return { text: `aviso\n${JSON.stringify({ total: a.secao === "tarefas" ? 45 : itens.length, itens, tem_mais: a.secao === "tarefas" && a.pagina === 1 })}`, isError: false };
    },
  });
  return { r, banco, enviadas, ligacoes };
}
const cfg = { ativo: true, hora: "06:00", dias: [0, 1, 2, 3, 4, 5, 6], conversaId: "eu", ligar: true };

test("manda tudo, sem cortar, tira as próprias mensagens e liga", async () => {
  const { r, enviadas, ligacoes } = monta();
  r.salvar(cfg, new Date(2026, 11, 25, 5, 0));
  await r.ciclo(new Date(2026, 11, 25, 6, 0));
  await r.ciclo(new Date(2026, 11, 25, 6, 1));
  const tudo = enviadas.join("\n");
  assert.ok(enviadas.every((m) => m.length <= 1000), "cada mensagem cabe no limite do envio");
  assert.equal(tudo.split("ATRASADA").length - 1, 45);
  assert.match(tudo, /T2-4/);
  assert.match(tudo, /Cliente \(2\)/);
  assert.doesNotMatch(tudo, /Eu mesmo/);
  assert.equal(ligacoes.length, 1);
  assert.match(ligacoes[0], /45 tarefas em aberto/);
});

test("parte que falha é avisada; muito atrasado manda só o texto", async () => {
  const { r, enviadas, ligacoes } = monta({ falha: "prazos" });
  r.salvar(cfg, new Date(2026, 11, 25, 5, 0));
  await r.ciclo(new Date(2026, 11, 25, 14, 0));
  assert.match(enviadas.join("\n"), /Não consegui consultar: sem acesso/);
  assert.equal(ligacoes.length, 0);
});

test("só envia a número autorizado", () => {
  assert.throws(() => monta().r.salvar({ ...cfg, conversaId: "outro" }), /autorize/);
});
