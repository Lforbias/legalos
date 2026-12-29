/**
 * Gera o catálogo do MCP completo a partir do próprio código do site: `npm run mcp:catalogo`.
 * Três fontes: ações ("use server"), consultas (serviços usados pelas telas) e rotas com sessão (exportar, baixar, enviar arquivo).
 * Função nova no site entra no MCP ao regerar; o teste mcp-completo avisa quando o arquivo está desatualizado.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "..");
export const OUTPUT = path.join(ROOT, "src/server/mcp-completo/catalogo.gerado.ts");

/** Fora do MCP de propósito. Cada linha é uma decisão de segurança, não uma lacuna. */
const EXCLUDED_FILES: [RegExp, string][] = [
  [/^src\/modules\/(auth|account)\//, "login, senha e verificação em duas etapas"],
  [/^src\/modules\/(api-keys|webhooks)\//, "chaves de API e webhooks abrem acesso permanente para fora"],
  [/^src\/modules\/(vault|court-credentials)\//, "cofre de senhas e credenciais de tribunal"],
  [/^src\/modules\/platform\/|^src\/app\/admin\//, "administração da plataforma (outros escritórios)"],
  [/^src\/modules\/rute\/(actions|oauth-actions)\.ts$|^src\/modules\/approvals\//, "a IA não aprova as próprias propostas nem muda o próprio acesso"],
];
const EXCLUDED_NAMES = /password|senha|mfa|totp|apikey|secret|credential|reveal|pairing|token|certificate(?=.*upload)|upload.*certificate/i;
const SECRET_FIELDS = /^(password|senha|secret|clientSecret|apiKey|privateKey|pfx|certificatePassword|accessToken|refreshToken|token)$/;
const EXCLUDED_ROUTES = /^src\/app\/(primarios|api\/integrations|api\/portal|api\/oauth|api\/mcp|api\/rute\/skill)/;

/** Nomes em português para a busca (o código usa inglês). */
const LABELS: Record<string, string> = {
  activities: "atividades", agenda: "agenda compromisso audiência reunião", agents: "agentes", ai: "inteligência artificial", alerts: "alertas", billing: "assinatura plano cobrança", box: "intimações caixa", calculos: "cálculos", "case-followups": "acompanhamento do processo", "case-import": "importar processos", "case-intake": "entrada de caso", cases: "processos casos", certificates: "certificado digital", "chat-export": "exportar conversa", "client-story": "história do cliente", "client-updates": "novidades ao cliente", clients: "clientes contatos", comercial: "comercial vendas", complaints: "reclamações", copiloto: "copiloto", courier: "diligências correspondente", "court-catalog": "tribunais fontes conexões", cowork: "cowork equipe chat interno reunião", crm: "crm oportunidades leads propostas", deadlines: "prazos", djen: "diário publicações djen oab", "document-package": "pacote de documentos", documents: "documentos arquivos", "equipe-risco": "risco da equipe", "fee-guides": "guias custas", feedback: "sugestões", finance: "financeiro lançamentos honorários faturas caixa pagamentos", "finance-questions": "perguntas financeiras", "first-things": "primeiros passos", followup: "retorno", google: "google drive agenda", inbox: "intimações entrada triagem", inss: "inss benefício previdenciário", judicial: "intimações judicial", jurimetry: "jurimetria", kanban: "kanban quadro cartão", launch: "lançamento", legalmail: "legalmail protocolo", limitation: "prescrição", metas: "metas", mni: "mni tribunal pje", "my-day": "meu dia", "notice-whatsapp": "aviso por whatsapp", notifications: "notificações", organizations: "escritório", petitions: "petições peças", pje: "pje", "portal-access": "acesso ao portal do cliente", "portal-finance": "financeiro do portal", "portal-track": "acompanhamento do portal", portal: "portal do cliente", prospecting: "prospecção", push: "notificação no celular", "raio-x": "raio-x", routine: "rotina", "rpv-beneficio": "rpv precatório benefício", settlements: "acordos", signatures: "assinaturas eletrônicas", "similar-clients": "clientes parecidos", snippets: "textos prontos", tasks: "tarefas", team: "equipe usuários membros permissões convites", templates: "modelos timbrado", thesis: "teses", timesheet: "horas apontamento", welcome: "boas-vindas", whatsapp: "whatsapp conversas mensagens atendimento e-mail", workflows: "fluxos etapas",
};

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join("/");
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])).sort();
const importPath = (f: string) => `@/${rel(f).replace(/^src\//, "").replace(/\.tsx?$/, "")}`;

export function generate() {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile).config, ts.sys, ROOT);
  const files = walk(path.join(ROOT, "src")).filter((f) => !rel(f).startsWith("src/tests/") && f !== OUTPUT);
  const program = ts.createProgram(files, { ...config.options, incremental: false });
  const checker = program.getTypeChecker();
  const source = (f: string) => program.getSourceFile(f)!;

  type Fn = { name: string; node: ts.FunctionLikeDeclaration; doc: string };
  const exportedFns = (sf: ts.SourceFile): Fn[] => {
    const out: Fn[] = [];
    const doc = (n: ts.Node) => (ts.getJSDocCommentsAndTags(n).map((d) => (ts.isJSDoc(d) ? ts.getTextOfJSDocComment(d.comment) ?? "" : "")).join(" ")).replace(/\s+/g, " ").trim().slice(0, 300);
    for (const s of sf.statements) {
      const exported = ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      if (ts.isFunctionDeclaration(s) && s.name) out.push({ name: s.name.text, node: s, doc: doc(s) });
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) && ts.isIdentifier(d.name)) out.push({ name: d.name.text, node: d.initializer, doc: doc(s) });
    }
    return out;
  };

  // ---------- tipo TypeScript -> JSON Schema ----------
  type Schema = Record<string, unknown>;
  const schemaOf = (type: ts.Type, depth = 0, seen = new Set<ts.Type>()): Schema => {
    const flags = type.flags;
    if (type.isUnion()) {
      const parts = type.types.filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
      if (!parts.length) return { type: "null" };
      if (parts.every((t) => t.isStringLiteral())) return { type: "string", enum: parts.map((t) => (t as ts.StringLiteralType).value) };
      if (parts.every((t) => t.flags & ts.TypeFlags.BooleanLike)) return { type: "boolean" };
      return parts.length === 1 ? schemaOf(parts[0]!, depth, seen) : { anyOf: parts.slice(0, 6).map((t) => schemaOf(t, depth + 1, seen)) };
    }
    if (type.isStringLiteral()) return { const: type.value };
    if (flags & ts.TypeFlags.StringLike) return { type: "string" };
    if (flags & ts.TypeFlags.NumberLike) return { type: "number" };
    if (flags & ts.TypeFlags.BooleanLike) return { type: "boolean" };
    if (flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return {};
    const symbol = type.getSymbol()?.getName();
    if (symbol === "Date") return { type: "string", format: "date-time", "x-date": true };
    if (symbol === "FormData") return { type: "object", "x-formdata": true };
    if (symbol === "URLSearchParams") return { type: "object", "x-searchparams": true };
    if (symbol === "Uint8Array" || symbol === "Buffer" || symbol === "ArrayBuffer") return { type: "string", "x-base64": true };
    if (checker.isArrayType(type)) return { type: "array", items: schemaOf(checker.getTypeArguments(type as ts.TypeReference)[0]!, depth + 1, seen) };
    if (depth > 3 || seen.has(type)) return { type: "object" };
    seen.add(type);
    const properties: Schema = {};
    const required: string[] = [];
    for (const p of checker.getPropertiesOfType(type).slice(0, 60)) {
      const decl = p.valueDeclaration ?? p.declarations?.[0];
      if (!decl) continue;
      const pt = checker.getTypeOfSymbolAtLocation(p, decl);
      if (pt.getCallSignatures().length) continue;
      properties[p.getName()] = schemaOf(pt, depth + 1, seen);
      if (!(p.flags & ts.SymbolFlags.Optional)) required.push(p.getName());
    }
    seen.delete(type);
    return Object.keys(properties).length ? { type: "object", properties, ...(required.length ? { required } : {}) } : { type: "object" };
  };

  // ---------- zod usado para validar um parâmetro `unknown` ----------
  const exportedConst = (sym: ts.Symbol | undefined): { file: string; name: string } | null => {
    if (!sym) return null;
    const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    const d = real.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !ts.isVariableStatement(d.parent.parent)) return null;
    const exported = ts.getModifiers(d.parent.parent)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const file = d.getSourceFile();
    // arquivo "use server" só pode exportar funções
    return exported && rel(file.fileName).startsWith("src/") ? { file: file.fileName, name: real.getName() } : null;
  };
  type Zod = { ref?: { file: string; name: string }; text?: string };
  const zodFor = (fn: ts.FunctionLikeDeclaration, param: string, depth = 0): Zod | null => {
    let found: Zod | null = null;
    const visit = (n: ts.Node) => {
      if (found || !ts.isCallExpression(n)) {
        if (!found) ts.forEachChild(n, visit);
        return;
      }
      const callee = n.expression;
      const isParam = (a?: ts.Expression) => a && ts.isIdentifier(a) && a.text === param;
      let schema: ts.Expression | null = null;
      if (ts.isIdentifier(callee) && callee.text === "parse" && isParam(n.arguments[1])) schema = n.arguments[0]!;
      else if (ts.isPropertyAccessExpression(callee) && /^(safeParse|parse)(Async)?$/.test(callee.name.text) && isParam(n.arguments[0]) && callee.expression.getText() !== "JSON") schema = callee.expression;
      if (schema) {
        const ref = ts.isIdentifier(schema) ? exportedConst(checker.getSymbolAtLocation(schema)) : null;
        const local = ts.isIdentifier(schema) ? checker.getSymbolAtLocation(schema)?.valueDeclaration?.getText() : undefined;
        found = ref ? { ref } : { text: (local ?? schema.getText()).replace(/\s+/g, " ").slice(0, 900) };
        return;
      }
      // o parâmetro segue inteiro para um serviço: procura a validação lá dentro
      const index = n.arguments.findIndex((a) => isParam(a));
      if (index >= 0 && depth < 2 && ts.isIdentifier(callee)) {
        let sym = checker.getSymbolAtLocation(callee);
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
        const d = sym?.valueDeclaration;
        if (d && ts.isFunctionDeclaration(d)) {
          const next = d.parameters[index]?.name;
          if (next && ts.isIdentifier(next)) found = zodFor(d, next.text, depth + 1);
        }
      }
      if (!found) ts.forEachChild(n, visit);
    };
    if (fn.body) visit(fn.body);
    return found;
  };

  type Param = { name: string; optional: boolean; schema: Schema; zod?: { file: string; name: string } };
  const paramsOf = (fn: ts.FunctionLikeDeclaration, skip: number): Param[] =>
    fn.parameters.slice(skip).map((p, i) => {
      const name = ts.isIdentifier(p.name) ? p.name.text : `arg${i + 1}`;
      const schema = schemaOf(checker.getTypeAtLocation(p));
      const out: Param = { name, optional: Boolean(p.questionToken || p.initializer), schema };
      if (schema["x-formdata"]) {
        const fields = [...(fn.body?.getText().matchAll(/\.(?:get|getAll)\(\s*["']([\w.-]+)["']/g) ?? [])].map((m) => m[1]);
        if (fields.length) schema.description = `Campos do formulário: ${[...new Set(fields)].join(", ")}. Arquivo vai como {nome, tipo, base64}.`;
      } else if (!schema.type || schema.type === "object" && !schema.properties) {
        const z = zodFor(fn, name);
        if (z?.ref) out.zod = z.ref;
        else if (z?.text) schema.description = `Validação: ${z.text}`;
        else schema.description = `Trecho que usa este campo: ${(fn.body?.getText() ?? "").replace(/\s+/g, " ").slice(0, 500)}`;
      }
      return out;
    });

  type Entry = { id: string; kind: "acao" | "consulta" | "rota"; file: string; fn: string; title: string; keywords: string; params: Param[]; write: boolean; confirm: boolean; gestorOnly: boolean };
  const entries: Entry[] = [];
  const skipped: { file: string; fn: string; reason: string }[] = [];

  const DESTRUCTIVE = /delete|remove|cancel|revoke|send|resend|pay|settle|refund|charge|transfer|reverse|archive|close|stop|disconnect|purge|erase|anonym|emit|publish|sign|protocol|reject|discard|suspend|reset|merge|bulk|notify|reconcile|balanceadjust|invite|call|role|permission|member/i;
  const ACTION_READ = /^(list|get|search|load|find|count|fullTimeline|readOlder|preview|olderRequestStatus|connectionStatus|qrStatus|numberQrStatus|newActivityOptions|campaignClientOptions)/;
  const WRITES = /\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(|\$executeRaw|\bsendMail\(|method:\s*["'](POST|PUT|PATCH|DELETE)["']/;
  const humanize = (s: string) => s.replace(/Action$/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

  // ---------- 1. ações ----------
  for (const f of files) {
    const sf = source(f);
    const first = sf.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isStringLiteral(first.expression) || first.expression.text !== "use server") continue;
    const file = rel(f);
    const excluded = EXCLUDED_FILES.find(([re]) => re.test(file));
    const text = sf.getFullText();
    // funções locais do arquivo que resolvem o escritório logado (ex.: `const who = () => requireTenant()`)
    const guards = ["requireTenant", "getTenant", "requireBoxV3Tenant", "requireComercial"];
    const locals: [string, string][] = [];
    sf.forEachChild((n) => {
      if (ts.isFunctionDeclaration(n) && n.name) locals.push([n.name.text, n.getText()]);
      if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) locals.push([d.name.text, d.getText()]);
    });
    const calls = (body: string) => guards.some((g) => new RegExp(`\\b${g}\\b\\s*[(,)]`).test(body));
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, body] of locals) if (!guards.includes(name) && calls(body)) (guards.push(name), (changed = true));
    }
    const mod = file.split("/")[2]!;
    const paths = [...text.matchAll(/revalidatePath\(\s*[`"']\/([\w-]+)/g)].map((m) => m[1]);
    for (const { name, node, doc } of exportedFns(sf)) {
      const skip = (reason: string) => skipped.push({ file, fn: name, reason });
      if (excluded) { skip(excluded[1]); continue; }
      if (EXCLUDED_NAMES.test(name)) { skip("senha, credencial ou token"); continue; }
      const body = node.body?.getText() ?? "";
      if (/\brequire(Platform|Gift)\w*\(/.test(body)) { skip("administração da plataforma"); continue; }
      if (!calls(body)) { skip("página pública, sem login do escritório"); continue; }
      const params = paramsOf(node, 0);
      if (params.some((p) => Object.keys((p.schema.properties as object) ?? {}).some((k) => SECRET_FIELDS.test(k)))) { skip("recebe senha ou chave"); continue; }
      entries.push({
        id: `acao.${mod}.${name.replace(/Action$/, "")}`, kind: "acao", file, fn: name, title: doc || humanize(name),
        keywords: `${LABELS[mod] ?? mod} ${[...new Set(paths)].join(" ")} ${humanize(name)}`, params,
        write: !(ACTION_READ.test(name) && !/revalidatePath/.test(body)), confirm: DESTRUCTIVE.test(name) && !ACTION_READ.test(name), gestorOnly: false,
      });
    }
  }

  // ---------- 2. consultas (serviços que as telas chamam) ----------
  const usedByScreens = new Set<string>();
  for (const f of files.filter((f) => rel(f).startsWith("src/app/") || rel(f).startsWith("src/modules/"))) {
    for (const s of source(f).statements) {
      if (!ts.isImportDeclaration(s) || s.importClause?.isTypeOnly) continue;
      const bindings = s.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const el of bindings.elements) {
        let sym = checker.getSymbolAtLocation(el.name);
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
        const d = sym?.valueDeclaration;
        if (d) usedByScreens.add(`${rel(d.getSourceFile().fileName)}#${sym!.getName()}`);
      }
    }
  }
  const READ_NAME = /^(list|get|search|find|count|load|summar|report|overview|preview|check|is|has|resolve|build|compute|calc|read|view|suggest|metrics|stats)|(List|Report|Summary|Overview|Options|Stats|Timeline|History|Metrics|Board|Dashboard)$/;
  const HELPERS = /OrCreate|ensure/i;
  for (const f of files.filter((f) => /^src\/server\//.test(rel(f)))) {
    const sf = source(f);
    const file = rel(f);
    for (const { name, node, doc } of exportedFns(sf)) {
      if (!usedByScreens.has(`${file}#${name}`)) continue;
      const first = node.parameters[0];
      if (!first || !/^TenantContext$/.test(first.type?.getText() ?? "")) continue;
      const body = node.body?.getText() ?? "";
      if (!READ_NAME.test(name) || HELPERS.test(name) || WRITES.test(body)) continue;
      if (EXCLUDED_NAMES.test(name) || /apikey|webhook|vault|court-credential|platform|mcp-auth|certificate/.test(file)) { skipped.push({ file, fn: name, reason: "senha, credencial ou token" }); continue; }
      const mod = path.basename(file).replace(/(\.service)?\.ts$/, "");
      const key = mod.replace(/-(service|extras)$/, "");
      // sem checagem própria de permissão, a tela é quem protege: aqui fica só para sócio e administrador
      const guarded = /\bassert\w*\(\s*ctx|\bcan\(\s*ctx|Visibility\(\s*ctx|ctx\.(permissions|isOwner|roleKey)/.test(body);
      entries.push({
        id: `consulta.${mod}.${name}`, kind: "consulta", file, fn: name, title: doc || humanize(name),
        keywords: `${LABELS[key] ?? LABELS[`${key}s`] ?? key} ${humanize(name)}`, params: paramsOf(node, 1), write: false, confirm: false, gestorOnly: !guarded,
      });
    }
  }

  // ---------- 3. rotas com sessão (exportar, baixar, enviar arquivo) ----------
  for (const f of files.filter((f) => /^src\/app\/.*route\.ts$/.test(rel(f)))) {
    const file = rel(f);
    const sf = source(f);
    const text = sf.getFullText();
    if (!/\b(getTenant|requireTenant)\b/.test(text)) continue;
    if (EXCLUDED_ROUTES.test(file)) { skipped.push({ file, fn: "rota", reason: "portal do cliente, integração externa ou acesso" }); continue; }
    const route = file.replace(/^src\/app/, "").replace(/\/route\.ts$/, "").replace(/\/\([^)]+\)/g, "");
    for (const s of sf.statements) {
      const names: string[] = [];
      if (ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isFunctionDeclaration(s) && s.name) names.push(s.name.text);
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) names.push(d.name.text);
      }
      for (const method of names.filter((n) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(n))) {
        const hints = [...text.matchAll(/(?:sp|searchParams|form|formData|fd|body)\??\.(?:get\(\s*["']([\w.-]+)["']|([a-zA-Z]\w+)\b(?!\())/g)].map((m) => m[1] ?? m[2]!).filter((x) => !["get", "searchParams", "nextUrl"].includes(x));
        const pathNames = [...route.matchAll(/\[+(?:\.\.\.)?(\w+)\]+/g)].map((m) => m[1]!);
        const params: Param[] = [
          ...pathNames.map((n) => ({ name: n, optional: false, schema: { type: "string" } as Schema })),
          { name: "query", optional: true, schema: { type: "object", description: `Filtros da URL.${method === "GET" && hints.length ? ` Vistos no código: ${[...new Set(hints)].join(", ")}.` : ""}` } },
          ...(method === "GET" ? [] : [
            { name: "json", optional: true, schema: { type: "object", description: `Corpo JSON.${hints.length ? ` Campos vistos no código: ${[...new Set(hints)].join(", ")}.` : ""}` } },
            { name: "formulario", optional: true, schema: { type: "object", description: "Corpo multipart (envio de arquivo). Arquivo vai como {nome, tipo, base64}." } },
          ]),
        ];
        const words = route.replace(/^\/api\//, "").replace(/\[[^\]]*\]/g, "").split("/").filter(Boolean).join(" ");
        entries.push({ id: `rota.${method}${route}`, kind: "rota", file, fn: method, title: `${method} ${route}`, keywords: `${words} arquivo baixar exportar enviar ${LABELS[words.split(" ")[0]!] ?? ""}`, params, write: method !== "GET", confirm: method === "DELETE", gestorOnly: false });
      }
    }
  }

  const seen = new Map<string, number>();
  for (const e of entries) {
    const n = (seen.get(e.id) ?? 0) + 1;
    seen.set(e.id, n);
    if (n > 1) e.id = `${e.id}~${n}`;
  }

  // ---------- saída ----------
  const zodImports = new Map<string, string>();
  const q = JSON.stringify;
  const body = entries.map((e) => {
    const params = e.params.map(({ zod, ...p }) => {
      if (!zod) return q(p);
      const key = `${zod.file}#${zod.name}`;
      if (!zodImports.has(key)) zodImports.set(key, `z${zodImports.size}`);
      return `${q(p).slice(0, -1)},"zod":async()=>(await import(${q(importPath(zod.file))})).${zod.name}}`;
    });
    const { file, fn, ...meta } = e;
    return `  {...${q({ ...meta, params: undefined })},params:[${params.join(",")}],load:async()=>(await import(${q(importPath(path.join(ROOT, file)))})).${fn} as Fn},`;
  });
  const content = `// GERADO por scripts/mcp-catalogo.ts (npm run mcp:catalogo). Não edite à mão.
/* eslint-disable */
import type { CatalogEntry, Fn } from "./tipos";

export const CATALOG: CatalogEntry[] = [
${body.join("\n")}
];

export const SKIPPED: { file: string; fn: string; reason: string }[] = [
${skipped.map((s) => `  ${q(s)},`).join("\n")}
];
`;
  return { content, entries, skipped };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const { content, entries, skipped } = generate();
  fs.writeFileSync(OUTPUT, content);
  const count = (k: string) => entries.filter((e) => e.kind === k).length;
  console.log(`ações ${count("acao")} | consultas ${count("consulta")} | rotas ${count("rota")} | fora ${skipped.length}`);
}
