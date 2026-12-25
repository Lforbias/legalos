import test from "node:test";
import assert from "node:assert/strict";
import { ajustar } from "./ajustar.mjs";

const t = { name: "criar_processo", inputSchema: { required: ["number", "title"], properties: { number: { type: "string" }, title: { type: "string" } } } };
test("caso sem CNJ fica sem número e a referência vai para o número antigo", () => {
  const r = ajustar(t, { nature: "CASE", number: "CASO-2026-001", claimValue: "0", distributedAt: "2026-12-24" });
  assert.deepEqual([r.number, r.legacyNumber, r.claimValue, r.distributedAt], ["", "CASO-2026-001", "", ""]);
  assert.equal(ajustar(t, { number: "0000000-00.2026.8.26.0000" }).number, "");
});
test("processo judicial mantém o que foi informado", () => assert.equal(ajustar(t, { nature: "JUDICIAL", number: "1000897-85.2026.5.02.0012" }).number, "1000897-85.2026.5.02.0012"));
