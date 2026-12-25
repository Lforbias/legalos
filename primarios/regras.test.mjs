import test from "node:test";
import assert from "node:assert/strict";
import { regra } from "./regras.mjs";

const t = (name, readOnlyHint, destructiveHint) => ({ name, annotations: { readOnlyHint, destructiveHint } });
test("leitura é livre", () => assert.equal(regra(t("ver_cliente", true, false)), "ler"));
test("tarefa interna executa", () => assert.equal(regra(t("criar_tarefa", false, true)), "executar"));
test("proposta do LegalOS passa", () => assert.equal(regra(t("propor_cliente", false, false)), "propor"));
test("prazo, dinheiro, envio e desconhecidas pedem aprovação", () => {
  for (const n of ["atualizar_prazo", "criar_lancamento", "criar_contrato_honorarios", "enviar_mensagem_chat", "qualquer_coisa"]) assert.equal(regra(t(n, false, true)), "aprovar", n);
  assert.equal(regra({ name: "propor_x" }), "aprovar");
});

test("envio de mensagem sempre pede aprovação", () => {
  for (const name of ["enviar_whatsapp", "enviar_email"]) assert.equal(regra({ name, annotations: { readOnlyHint: false, destructiveHint: true } }), "aprovar");
});
