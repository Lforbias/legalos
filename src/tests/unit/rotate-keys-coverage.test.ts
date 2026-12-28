import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { courtFromCnj } from "@/app/api/court-sync/match-processes/court";

const root = process.cwd();
const rotate = readFileSync(path.join(root, "src/lib/security/rotate-keys.ts"), "utf8");

describe("troca de chaves cobre tudo o que é cifrado", () => {
  it("toda coluna *Enc do schema está na troca de chaves (no modelo certo)", () => {
    const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
    const missing: string[] = [];
    for (const [, model, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      const columns = [...body!.matchAll(/^\s+(\w+Enc)\s+String/gm)].map((m) => m[1]!);
      if (!columns.length) continue;
      const delegate = model![0]!.toLowerCase() + model!.slice(1);
      if (!rotate.includes(`db.${delegate}.findMany`)) missing.push(model!);
      for (const c of columns) if (!rotate.includes(c)) missing.push(`${model}.${c}`);
    }
    expect(missing).toEqual([]);
  });

  it("toda coluna *_enc criada só por SQL também está", () => {
    const schema = readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
    const dir = path.join(root, "prisma/migrations");
    const sql = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => readFileSync(path.join(dir, d.name, "migration.sql"), "utf8")).join("\n");
    const raw = [...new Set([...sql.matchAll(/\b([a-z_]+_enc)\b\"?\s+text\b/gi)].map((m) => m[1]!))].filter((c) => !schema.includes(`"${c}"`));
    for (const c of raw) expect(rotate).toContain(c);
  });
});

describe("tribunal deduzido do número CNJ", () => {
  const cnj = (jtr: string) => `0000001022024${jtr}0100`;
  it("só o TJSP ganha eproc", () => {
    expect(courtFromCnj(cnj("826"))).toEqual({ court: "TJSP", courtState: "SP", courtSystem: "eproc" });
    expect(courtFromCnj(cnj("813"))).toEqual({ court: "TJMG", courtState: "MG", courtSystem: "" });
    expect(courtFromCnj(cnj("502"))).toEqual({ court: "TRT2", courtState: "", courtSystem: "" });
    expect(courtFromCnj(cnj("403"))).toEqual({ court: "TRF3", courtState: "", courtSystem: "" });
    expect(courtFromCnj(cnj("100"))).toEqual({ court: "", courtState: "", courtSystem: "" });
  });
});
