import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("o servidor MCP responde pelo stdio e não sai da pasta dos dossiês", async (t) => {
  const pastas = { RAIZ: [{ id: "IDX", name: "índice" }], CLI: [] };
  const google = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/token") return res.end(JSON.stringify({ access_token: "A" }));
    if (url.pathname === "/drive/v3/files/IDX") return res.end("# Índice\n\n- Maria Souza · 529.982.247-25 · https://drive.google.com/drive/folders/CLI\n");
    if (url.pathname === "/drive/v3/files") return res.end(JSON.stringify({ files: pastas[/'([^']+)' in parents/.exec(url.searchParams.get("q"))[1]] ?? [] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => google.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${google.address().port}`;
  const token = path.join(mkdtempSync(path.join(tmpdir(), "dossie-")), "token.json");
  writeFileSync(token, JSON.stringify({ refresh_token: "R" }));
  const mcp = spawn(process.execPath, [fileURLToPath(new URL("./dossie-mcp.mjs", import.meta.url))], { env: { PATH: process.env.PATH, GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s", DOSSIE_PASTA_ID: "RAIZ", DOSSIE_TOKEN_FILE: token, GOOGLE_API_BASE: base, GOOGLE_TOKEN_URL: `${base}/token` } });
  t.after(() => { mcp.kill(); google.close(); });

  let resto = "";
  const fila = [];
  mcp.stdout.on("data", (d) => {
    const linhas = (resto + d).split("\n");
    resto = linhas.pop();
    for (const l of linhas) fila.shift()?.(JSON.parse(l));
  });
  let n = 0;
  const pedir = (method, params) => new Promise((r) => { fila.push(r); mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params })}\n`); });
  const chamar = async (name, args) => (await pedir("tools/call", { name, arguments: args })).result;

  assert.equal((await pedir("initialize", {})).result.serverInfo.name, "legalos-dossie");
  assert.equal((await pedir("tools/list")).result.tools.length, 5);
  assert.match((await chamar("clientes_buscar", { consulta: "souza" })).content[0].text, /"cliente_id": "CLI"/);
  assert.match((await chamar("clientes_buscar", { consulta: "529.982" })).content[0].text, /Maria Souza/);
  const fora = await chamar("cliente_situacao", { cliente_id: "OUTRA-PASTA" });
  assert.equal(fora.isError, true);
  assert.match(fora.content[0].text, /fora do índice/);
});
