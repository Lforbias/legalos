import test from "node:test";
import assert from "node:assert/strict";
import { novoCodigo, entender } from "./aprovar.mjs";

const { guardar } = novoCodigo("123456");
test("reconhece o código digitado, falado e separado", () => {
  for (const f of ["123456", "aprovar 123456", "pode aprovar, 123 456", "autorizo um dois três quatro cinco seis", "Aprovar 2 123456"]) assert.equal(entender(f, guardar).temCodigo, true, f);
  assert.equal(entender("Aprovar 2 123456", guardar).item, 2);
});
test("código errado não passa", () => assert.equal(entender("aprovar 654321", guardar).temCodigo, false));
test("palavra-chave", () => assert.equal(entender("autorizo girassol", novoCodigo("Girassol").guardar).temCodigo, true));
test("pergunta sobre aprovações não é aprovação", () => {
  const r = entender("quais aprovações estão pendentes?", guardar);
  assert.equal(r.aprovar || r.recusar || r.temCodigo, false);
  assert.equal(entender("cancela a audiência de amanhã", guardar).recusar, false);
});
test("recusa código fraco", () => { assert.throws(() => novoCodigo("sim")); assert.throws(() => novoCodigo("123")); assert.match(novoCodigo().codigo, /^\d{6}$/); });
