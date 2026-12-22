import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { __setAiProviderForTests, type AiProvider } from "@/lib/ai/provider";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { setOrgAiEnabled } from "@/server/services/ai.service";
import { createCase } from "@/server/services/case.service";
import { cachedInterpretation, interpretMovement, movementAiAvailability } from "@/server/services/movement-ai.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const reply = JSON.stringify({ aconteceu: "O juiz pediu documentos.", exigeAcao: "sim", acao: "Juntar os documentos.", proximoPasso: "Nova análise.", textoCliente: "Olá! Precisamos de documentos." });

describe("Interpretar com IA — provedor simulado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let finance: Awaited<ReturnType<typeof addMember>>;
  let open: { id: string };
  let secret: { id: string };
  const sent: string[] = [];
  const fake: AiProvider = {
    name: "teste", model: "modelo-teste",
    async complete({ messages }) {
      sent.push(messages[0]!.content);
      return { text: "```json\n" + reply + "\n```", inputTokens: 50, outputTokens: 10, model: "modelo-teste" };
    },
  };
  const event = (caseId: string, source: "IMPORTED" | "INTERNAL" = "IMPORTED") =>
    db.caseEvent.create({ data: { organizationId: A.org.id, caseId, source, kind: "COURT_MOVEMENT", title: "Despacho", description: "Intime-se o autor, CPF 529.982.247-25, a@b.com.br, para juntar documentos." } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("mov-A");
    B = await makeOrgWithOwner("mov-B");
    finance = await addMember(A.org.id, "FINANCE", "mov-fin");
    open = await createCase(A.ctx, { ...base, title: "Aberto" });
    secret = await createCase(A.ctx, { ...base, title: "Sigiloso", confidential: true });
    __setAiProviderForTests(fake);
  });
  afterAll(() => {
    __setAiProviderForTests(undefined);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("exige consentimento; mascara; guarda em cache; não cria prazo", async () => {
    const e = await event(open.id);
    await expect(interpretMovement(A.ctx, e.id)).rejects.toBeInstanceOf(ConflictError);
    expect(sent).toHaveLength(0);
    await setOrgAiEnabled(A.ctx, true);
    const first = await interpretMovement(A.ctx, e.id);
    expect(first).toMatchObject({ cached: false, result: { exigeAcao: "sim" } });
    expect(sent[0]).toContain("[CPF]");
    expect(sent[0]).toContain("[E-MAIL]");
    expect(sent[0]).not.toContain("529.982");
    expect((await interpretMovement(A.ctx, e.id)).cached).toBe(true);
    expect(sent).toHaveLength(1);
    expect(await db.aiUsage.count({ where: { organizationId: A.org.id, feature: "movement_interpret" } })).toBe(1);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "ai.interpret_movement" } })).toBe(1);
    expect(await db.deadline.count({ where: { organizationId: A.org.id } })).toBe(0);
    const row = await db.caseEvent.findUniqueOrThrow({ where: { id: e.id } });
    expect(cachedInterpretation(row)?.aconteceu).toBe("O juiz pediu documentos.");
    expect(cachedInterpretation({ ...row, description: "texto mudou" })).toBeNull();
  });

  it("sigiloso, registro interno, outro escritório e sem permissão ficam de fora", async () => {
    const before = sent.length;
    const s = await event(secret.id);
    await expect(interpretMovement(A.ctx, s.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await movementAiAvailability(A.ctx, secret.id)).canAsk).toBe(false);
    const internal = await event(open.id, "INTERNAL");
    await expect(interpretMovement(A.ctx, internal.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(interpretMovement(B.ctx, internal.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(interpretMovement(finance.ctx, internal.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(sent).toHaveLength(before);
  });

  it("sem chave: explica em português, sem citar variável", async () => {
    __setAiProviderForTests(null);
    const a = await movementAiAvailability(A.ctx, open.id);
    expect(a.canAsk).toBe(false);
    expect(a.notice).toContain("chave");
    expect(a.notice).not.toMatch(/[A-Z]+_[A-Z]+/);
  });

  it("com a chave do Gemini no ambiente, usa o Gemini sem configurar a RUTE", async () => {
    __setAiProviderForTests(undefined);
    vi.stubEnv("GEMINI_API_KEY", "chave-simulada");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: reply }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } }));
    });
    const e = await event(open.id);
    expect((await interpretMovement(A.ctx, e.id)).result.exigeAcao).toBe("sim");
    expect(urls[0]).toContain("generativelanguage.googleapis.com");
  });

  it("provedor escolhido pelo escritório vence a chave do Gemini do servidor", async () => {
    __setAiProviderForTests(undefined);
    vi.stubEnv("GEMINI_API_KEY", "chave-simulada");
    vi.stubEnv("OPENAI_API_KEY", "chave-openai-simulada");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return new Response("{}", { status: 500 });
    });
    await db.ruteSettings.upsert({ where: { organizationId: A.org.id }, create: { organizationId: A.org.id, provider: "OPENAI" }, update: { provider: "OPENAI" } });
    const e = await event(open.id);
    await expect(interpretMovement(A.ctx, e.id)).rejects.toThrow();
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.join()).not.toContain("googleapis");
    // Anthropic salvo na tela, sem chave em lugar nenhum: fica indisponível, não cai no Gemini
    await db.ruteSettings.update({ where: { organizationId: A.org.id }, data: { provider: "ANTHROPIC" } });
    await db.auditLog.create({ data: { organizationId: A.org.id, action: "rute.provider", resourceType: "organization" } });
    expect((await movementAiAvailability(A.ctx, open.id)).canAsk).toBe(false);
  });
});
