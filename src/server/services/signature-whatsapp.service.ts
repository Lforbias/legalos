import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { createTemplateRaw, WhatsappApiError } from "@/lib/whatsapp/client";
import { explainWhatsappFailure, type WaFailure } from "@/lib/whatsapp/failure";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { loadAuth } from "./whatsapp-auth";
import { syncTemplates } from "./whatsapp-account.service";
import { getTransport } from "./whatsapp-transport";

/**
 * WhatsApp da Assinatura LegalOS.
 * Na API oficial da Meta o escritório NÃO pode abrir conversa com texto livre: precisa de modelo aprovado.
 * O link usa um modelo UTILITY (3 variáveis); o código usa um modelo de AUTENTICAÇÃO (1 variável, botão "copiar código").
 * Sem modelo aprovado tentamos texto (só funciona dentro da janela de 24 h) e, se falhar, o e-mail assume.
 */
export const SIGNATURE_TEMPLATE_LANG = "pt_BR";
export const SIGNATURE_TEMPLATES = {
  link: { name: "legalos_assinatura_link", variables: 3, category: "UTILITY" },
  code: { name: "legalos_assinatura_codigo", variables: 1, category: "AUTHENTICATION" },
} as const;
/** Texto sugerido do modelo do link ({{1}} nome, {{2}} documento, {{3}} link). A Meta não aceita variável no início nem no fim do texto. */
export const SIGNATURE_LINK_TEMPLATE_BODY = "Olá, {{1}}. Seu escritório enviou o documento \"{{2}}\" para você assinar eletronicamente. Abra o link, leia o documento e confirme com o código que será enviado em seguida: {{3}} . Este link é pessoal, não o encaminhe.";

export type TemplateState = "approved" | "pending" | "rejected" | "missing";
export type WhatsappSetupState = "none" | "disabled" | "qr_disconnected" | "ready";
export type WhatsappSetup = {
  state: WhatsappSetupState;
  provider: "META" | "QR" | null;
  /** Pode mandar mensagem agora (conectado e ligado). */
  connected: boolean;
  /** Só na Meta: situação dos modelos de assinatura. */
  templates: { link: TemplateState; code: TemplateState } | null;
  /** Meta pronta para iniciar conversa: os dois modelos aprovados. */
  templatesReady: boolean;
  hasWaba: boolean;
};

const stateOf = (status: string | undefined): TemplateState => (!status ? "missing" : status === "APPROVED" ? "approved" : status === "REJECTED" || status === "DISABLED" ? "rejected" : "pending");

export async function whatsappSetup(organizationId: string): Promise<WhatsappSetup> {
  const a = await db.whatsappAccount.findFirst({ where: { organizationId, isPrimary: true }, select: { provider: true, enabled: true, qrState: true, wabaId: true } });
  if (!a) return { state: "none", provider: null, connected: false, templates: null, templatesReady: false, hasWaba: false };
  const provider = a.provider === "QR" ? "QR" : "META";
  if (!a.enabled) return { state: "disabled", provider, connected: false, templates: null, templatesReady: false, hasWaba: Boolean(a.wabaId) };
  if (provider === "QR") {
    const ok = a.qrState === "CONNECTED";
    return { state: ok ? "ready" : "qr_disconnected", provider, connected: ok, templates: null, templatesReady: true, hasWaba: false };
  }
  const rows = await db.whatsappTemplate.findMany({ where: { organizationId, name: { in: [SIGNATURE_TEMPLATES.link.name, SIGNATURE_TEMPLATES.code.name] }, language: SIGNATURE_TEMPLATE_LANG }, select: { name: true, status: true } });
  const st = (name: string) => stateOf(rows.find((r) => r.name === name)?.status);
  const templates = { link: st(SIGNATURE_TEMPLATES.link.name), code: st(SIGNATURE_TEMPLATES.code.name) };
  return { state: "ready", provider, connected: true, templates, templatesReady: templates.link === "approved" && templates.code === "approved", hasWaba: Boolean(a.wabaId) };
}

export type WaSendResult = { ok: true; via: "template" | "text" } | { ok: false; failure: WaFailure };

const asFailure = (e: unknown): WaFailure => {
  if (e instanceof WhatsappApiError) return explainWhatsappFailure({ code: e.code, status: e.status, message: e.message });
  return explainWhatsappFailure({ message: e instanceof Error ? e.message : String(e) });
};

async function approvedTemplate(organizationId: string, name: string): Promise<{ name: string; language: string } | null> {
  const t = await db.whatsappTemplate.findFirst({ where: { organizationId, name, language: SIGNATURE_TEMPLATE_LANG, status: "APPROVED" }, select: { name: true, language: true } });
  return t;
}

type Vars = { link: { name: string; title: string; url: string }; code: { code: string } };

/**
 * Entrega link ou código pelo WhatsApp do escritório. Meta: modelo aprovado quando existir; senão texto (só vale dentro da janela de 24 h).
 * Nunca lança: devolve o motivo traduzido para o escritório decidir (e para o e-mail assumir).
 */
export async function sendSignatureWhatsapp<K extends keyof Vars>(organizationId: string, waId: string, kind: K, vars: Vars[K], text: string): Promise<WaSendResult> {
  try {
    const tr = await getTransport(organizationId, undefined, { offChat: true });
    if (tr.provider === "META" && tr.sendTemplate) {
      const tpl = await approvedTemplate(organizationId, SIGNATURE_TEMPLATES[kind].name);
      if (tpl) {
        const v = vars as Vars["link"] & Vars["code"];
        const params = kind === "link" ? [v.name, v.title, v.url].map((p) => p.replace(/\s+/g, " ").trim().slice(0, 500) || "-") : [v.code];
        await tr.sendTemplate(waId, { name: tpl.name, language: tpl.language, params, ...(kind === "code" ? { otp: v.code } : {}) });
        return { ok: true, via: "template" };
      }
    }
    await tr.sendText(waId, text);
    return { ok: true, via: "text" };
  } catch (e) {
    const failure = asFailure(e);
    logger.warn("signature.legalos.whatsapp_failed", { organizationId, kind: failure.kind, err: e instanceof Error ? e.message : String(e) });
    return { ok: false, failure };
  }
}

/** Mensagem de teste do tipo assinatura (sem link real) para o celular informado. Não cria pedido nem consome nada. */
export async function sendSignatureTest(ctx: TenantContext, phone: string): Promise<{ via: "template" | "text"; to: string }> {
  assertCan(ctx, "documents:write");
  const waId = normalizeWaId(phone);
  if (!waId) throw new ValidationError("Informe o seu celular com DDD (ex.: 11 98765-4321).", { phone: ["Celular inválido."] });
  const setup = await whatsappSetup(ctx.organizationId);
  if (setup.state === "none") throw new ConflictError("O WhatsApp ainda não foi conectado neste escritório. Conecte em Atendimento → Configurações.");
  if (setup.state === "disabled") throw new ConflictError("O WhatsApp do escritório está desligado. Ligue em Atendimento → Configurações.");
  if (setup.state === "qr_disconnected") throw new ConflictError("O WhatsApp do escritório (QR-Code) está desconectado. Leia o QR-Code de novo em Atendimento → Configurações.");
  const office = (await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { name: true } }))?.name ?? "LegalOS";
  const who = (await db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }))?.name ?? "advogado";
  const url = "https://exemplo.invalid/assinar/TESTE";
  const text = `Teste de assinatura (${office}): esta é uma mensagem de teste do LegalOS. Nenhum documento foi enviado e o link abaixo não funciona.\n\nOlá, ${who}. Abra o link, leia o documento e confirme com o código de 6 dígitos que será enviado a você:\n${url}`;
  const r = await sendSignatureWhatsapp(ctx.organizationId, waId, "link", { name: who, title: "Mensagem de teste (sem documento)", url }, text);
  await audit({ action: "signature.legalos.whatsapp_test", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_account", metadata: { ok: r.ok, ...(r.ok ? { via: r.via } : { kind: r.failure.kind }) }, meta: ctx.meta });
  if (!r.ok) throw new ConflictError(r.failure.message);
  return { via: r.via, to: waId };
}

/** Envia à Meta os dois modelos de assinatura para aprovação e atualiza a lista local. Aprovação costuma levar de minutos a 1 dia. */
export async function createSignatureTemplates(ctx: TenantContext): Promise<{ created: string[]; existing: string[] }> {
  assertCan(ctx, "whatsapp:manage");
  const { account, auth, cfg } = await loadAuth(ctx.organizationId);
  if (!account.wabaId) throw new ConflictError("Informe o ID da conta do WhatsApp Business (WABA) ao conectar o número para criar modelos.");
  const have = await db.whatsappTemplate.findMany({ where: { organizationId: ctx.organizationId, name: { in: [SIGNATURE_TEMPLATES.link.name, SIGNATURE_TEMPLATES.code.name] }, language: SIGNATURE_TEMPLATE_LANG }, select: { name: true, status: true } });
  const created: string[] = [];
  const existing: string[] = [];
  const specs = [
    { name: SIGNATURE_TEMPLATES.link.name, category: SIGNATURE_TEMPLATES.link.category, components: [{ type: "BODY", text: SIGNATURE_LINK_TEMPLATE_BODY, example: { body_text: [["Maria", "Procuração", "https://app.exemplo.com.br/assinar/abc123"]] } }] },
    { name: SIGNATURE_TEMPLATES.code.name, category: SIGNATURE_TEMPLATES.code.category, components: [{ type: "BODY", add_security_recommendation: true }, { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copiar código" }] }] },
  ];
  for (const s of specs) {
    const cur = have.find((h) => h.name === s.name);
    if (cur && cur.status !== "REJECTED" && cur.status !== "DISABLED") { existing.push(s.name); continue; }
    try {
      await createTemplateRaw(cfg, auth.token, account.wabaId, { name: s.name, language: SIGNATURE_TEMPLATE_LANG, category: s.category, components: s.components });
      created.push(s.name);
    } catch (e) {
      if (e instanceof WhatsappApiError) throw new ConflictError(`A Meta não aceitou o modelo "${s.name}": ${e.message}`);
      throw e;
    }
  }
  await audit({ action: "signature.legalos.templates_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_account", metadata: { created, existing }, meta: ctx.meta });
  try { await syncTemplates(ctx); } catch { /* a lista local é atualizada ao sincronizar depois */ }
  return { created, existing };
}

