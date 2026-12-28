import "../load-env";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "../../src/lib/db/client";

/**
 * Gera uma planilha CSV (abre no Excel) com N escritórios da base da Receita que já está no banco local.
 * Não inclui quem está marcado "não contatar" e não inclui dados de sócios.
 * Uso: npx tsx scripts/prospecting/export-amostra.ts 15
 * O mesmo arquivo pode ser importado em /comercial/importar (colunas: nome, cnpj, telefone, email, rua, bairro, cep, ranking, fonte).
 */
async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Este exportador usa só o banco local.");
  const n = Math.min(500, Math.max(1, Number(process.argv[2]) || 15));
  const rows = await db.commercialProspect.findMany({
    where: { doNotContact: false },
    orderBy: [{ contactVerified: "desc" }, { legalName: "asc" }],
    take: n,
  });
  const q = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["nome", "cnpj", "telefone", "email", "rua", "bairro", "cep", "ranking", "fonte", "contato_conferido"];
  const lines = [head.join(";")];
  rows.forEach((r, i) => {
    lines.push([r.tradeName || r.legalName, r.cnpj, r.phone, r.email, r.address, r.neighborhood, r.postalCode, i + 1, `Base da Receita (competência ${r.sourceMonth})`, r.contactVerified ? "sim" : "não"].map(q).join(";"));
  });
  const dir = path.join(os.homedir(), "Downloads");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `amostra-${rows.length}-escritorios.csv`);
  writeFileSync(file, "﻿" + lines.join("\r\n") + "\r\n", "utf8");
  console.log(`${rows.length} escritórios gravados em ${file}`);
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
