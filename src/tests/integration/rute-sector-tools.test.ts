import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { SECTOR_KEYS } from "@/server/agents/registry/types";
import { TOOL_SECTOR } from "@/server/agents/registry/sectors";
import { listSectors, listSectorTools } from "@/server/agents/registry/sector-registry";
import { ensureWorkspace, listMyChannels } from "@/server/services/cowork-channel.service";
import { approveProposal, KINDS } from "@/server/services/rute-proposal.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { SECTOR_TOOL_NAMES } from "@/server/services/rute-sector-tools";
import { callTool, toolList, type ToolScope } from "@/server/services/rute-tools.service";
import { addMember, makeOrgWithOwner, makeUser } from "./helpers";

const origin = { via: "API" as const, connection: "test", provider: "API" };
const READ = new Set<ToolScope>(["read"]);
const PROPOSE = new Set<ToolScope>(["propose"]);
const ALL = new Set<ToolScope>(["read", "propose", "execute"]);
const NEW_SECTORS = ["cowork", "portal_cliente", "importacao_integracoes", "infra_seguranca", "portal_publico"] as const;
const HIGH = ["propor_pendencia_cliente", "propor_resposta_portal"];

describe("Setores antes vazios do MCP Central (Cowork, Portal do cliente, Importação, Segurança, Fontes públicas)", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;
  let caseId: string;
  const session = (ctx: typeof a.ctx) => ({ tenant: ctx, channel: "MCP" as const, connection: "test", provider: "MCP", principalId: "t", scopes: new Set(["read", "propose"] as const) });

  beforeAll(async () => {
    a = await makeOrgWithOwner("rute-setores");
    await setRuteFeature(a.ctx, "mcp", true, { consent: true });
    await setRuteFeature(a.ctx, "proposals", true);
    await ensureWorkspace(a.ctx);
    clientId = (await db.client.create({ data: { organizationId: a.org.id, name: "Cliente Portal", type: "PERSON" } })).id;
    caseId = (await db.case.create({ data: { organizationId: a.org.id, title: "Processo do Portal" } })).id;
  });

  it("toda ferramenta nova tem setor, só lê ou propõe, e os 5 setores aparecem para o dono", () => {
    const tools = new Map(toolList(a.ctx, ALL).map((t) => [t.name, t]));
    for (const n of SECTOR_TOOL_NAMES) {
      expect(tools.get(n), n).toBeTruthy();
      expect(["read", "propose"], n).toContain(tools.get(n)!.scope);
      expect(NEW_SECTORS as readonly string[], n).toContain(TOOL_SECTOR[n]);
    }
    for (const n of HIGH) expect(KINDS[tools.get(n)!.proposalKind!].risk, n).toBe("HIGH");
    const visible = listSectors(session(a.ctx)).map((s) => s.key);
    for (const s of NEW_SECTORS) expect(visible, s).toContain(s);
    expect(visible.every((s) => (SECTOR_KEYS as readonly string[]).includes(s))).toBe(true);
    expect(listSectorTools(session(a.ctx), "infra_seguranca").every((t) => t.policy === "auto")).toBe(true);
  });

  it("perfil sem permissão não vê segurança nem integrações", async () => {
    const lawyer = await addMember(a.org.id, "LAWYER", "setores-adv");
    const names = toolList(lawyer.ctx, ALL).map((t) => t.name);
    for (const n of ["trilha_auditoria", "sessoes_ativas", "configuracao_seguranca", "listar_chaves_api", "listar_webhooks", "diagnostico_operacional"]) expect(names, n).not.toContain(n);
  });

  it("Cowork: lista conversas e a mensagem proposta só aparece depois da aprovação", async () => {
    const general = (await listMyChannels(a.ctx))[0]!;
    const conv = await callTool(a.ctx, READ, origin, "listar_conversas_cowork", {});
    expect(conv.ok).toBe(true);
    expect((conv.data as { conversas: { id: string }[] }).conversas.map((c) => c.id)).toContain(general.id);

    const r = await callTool(a.ctx, PROPOSE, origin, "propor_mensagem_cowork", { channelId: general.id, body: "Reunião de pauta às 15h." });
    expect(r.ok).toBe(true);
    expect(await db.coworkMessage.count({ where: { channelId: general.id, body: "Reunião de pauta às 15h." } })).toBe(0);
    await approveProposal(a.ctx, (r.data as { id: string }).id);
    const lida = await callTool(a.ctx, READ, origin, "ler_conversa_cowork", { channelId: general.id });
    expect((lida.data as { mensagens: { texto: string }[] }).mensagens.map((m) => m.texto)).toContain("Reunião de pauta às 15h.");
    const busca = await callTool(a.ctx, READ, origin, "buscar_mensagens_cowork", { q: "pauta" });
    expect((busca.data as { resultados: unknown[] }).resultados.length).toBeGreaterThan(0);
  });

  it("Cowork: reunião proposta é criada na aprovação e aceita ata depois", async () => {
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_reuniao", { title: "Alinhamento semanal", date: "2027-01-12", startTime: "10:00", endTime: "11:00", addToAgenda: false });
    expect(r.ok).toBe(true);
    const res = await approveProposal(a.ctx, (r.data as { id: string }).id);
    const ata = await callTool(a.ctx, PROPOSE, origin, "propor_ata_reuniao", { meetingId: res.id, minutes: "Revisamos a carteira.", decisions: "Priorizar prazos da semana." });
    expect(ata.ok).toBe(true);
    await approveProposal(a.ctx, (ata.data as { id: string }).id);
    const ver = await callTool(a.ctx, READ, origin, "ver_reuniao", { id: res.id });
    expect(ver.data).toMatchObject({ titulo: "Alinhamento semanal", ata: "Revisamos a carteira.", decisoes: "Priorizar prazos da semana." });
  });

  it("Portal: sem acesso ao portal não dá para propor resposta; com acesso, só sai com confirmação reforçada", async () => {
    const semAcesso = await callTool(a.ctx, PROPOSE, origin, "propor_resposta_portal", { clientId, body: "Recebemos seus documentos." });
    expect(semAcesso.ok).toBe(false);
    expect(semAcesso.status).toBe(422);

    const portalUser = await makeUser("setores-portal");
    await db.portalAccount.create({ data: { organizationId: a.org.id, userId: portalUser.id, clientId } });
    expect((await callTool(a.ctx, READ, origin, "acessos_portal_cliente", { clientId })).data).toMatchObject({ tem_acesso: true });

    const r = await callTool(a.ctx, PROPOSE, origin, "propor_resposta_portal", { clientId, body: "Recebemos seus documentos." });
    expect(r.ok).toBe(true);
    const id = (r.data as { id: string }).id;
    await expect(approveProposal(a.ctx, id)).rejects.toBeInstanceOf(ValidationError);
    await approveProposal(a.ctx, id, { confirmHighRisk: true });
    const msgs = await callTool(a.ctx, READ, origin, "mensagens_portal_cliente", { clientId });
    expect(msgs.data).toMatchObject({ mensagens: [{ de: "escritório", texto: "Recebemos seus documentos." }] });

    const pend = await callTool(a.ctx, PROPOSE, origin, "propor_pendencia_cliente", { clientId, caseId, title: "Enviar comprovante de residência", dueDate: "2027-01-20" });
    const pendRes = await approveProposal(a.ctx, (pend.data as { id: string }).id, { confirmHighRisk: true });
    const done = await callTool(a.ctx, PROPOSE, origin, "propor_situacao_pendencia_cliente", { pendingId: pendRes.id, status: "DONE" });
    await approveProposal(a.ctx, (done.data as { id: string }).id);
    expect((await callTool(a.ctx, READ, origin, "pendencias_portal_cliente", { clientId })).data).toMatchObject({ pendencias: [{ id: pendRes.id, situacao: "DONE", vencimento: "20/01/2027" }] });
  });

  it("Portal: andamento proposto vira rascunho, nunca aparece direto ao cliente", async () => {
    const r = await callTool(a.ctx, PROPOSE, origin, "propor_andamento_portal", { caseId, originalText: "Juntada de petição intermediária.", plainText: "Enviamos ao juiz um novo pedido no seu processo." });
    expect(r.ok).toBe(true);
    await approveProposal(a.ctx, (r.data as { id: string }).id);
    expect((await callTool(a.ctx, READ, origin, "andamentos_portal_processo", { caseId })).data).toMatchObject({ andamentos: [{ situacao: "DRAFT", texto_simples: "Enviamos ao juiz um novo pedido no seu processo." }] });
  });

  it("Segurança e integrações: auditoria registra as propostas e as leituras não devolvem segredos", async () => {
    const trilha = await callTool(a.ctx, READ, origin, "trilha_auditoria", { acao: "rute.proposal_" });
    expect(trilha.ok).toBe(true);
    const regs = (trilha.data as { registros: Record<string, unknown>[] }).registros;
    expect(regs.length).toBeGreaterThan(0);
    expect(regs.every((r) => !("ip" in r) && !("metadata" in r))).toBe(true);
    for (const n of ["listar_importacoes", "listar_webhooks", "entregas_webhook", "listar_chaves_api", "configuracao_seguranca", "sessoes_ativas"]) expect((await callTool(a.ctx, READ, origin, n, {})).ok, n).toBe(true);
    expect((await callTool(a.ctx, READ, origin, "trilha_auditoria", { desde: "13/12/2026" })).status).toBe(422);
  });

  it("Fontes públicas: DataJud desligado não consulta e número inválido é recusado", async () => {
    await db.organization.update({ where: { id: a.org.id }, data: { datajudEnabled: false } });
    expect((await callTool(a.ctx, READ, origin, "situacao_datajud", {})).data).toMatchObject({ ligado_no_escritorio: false });
    expect((await callTool(a.ctx, READ, origin, "consultar_datajud", { numero: "0000000-00.0000.0.00.0000" })).status).toBe(422);
    expect((await callTool(a.ctx, READ, origin, "consultar_datajud", { numero: "1000123-45.2024.8.26.0100" })).ok).toBe(false);
    expect((await callTool(a.ctx, PROPOSE, origin, "propor_sincronizacao_datajud", { caseId })).ok).toBe(false);
    expect((await callTool(a.ctx, READ, origin, "comunicacoes_publicas_do_processo", { caseId })).data).toMatchObject({ comunicacoes: [], total: 0 });
  });
});
