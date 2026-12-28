import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { sendClientEmail, sendEmailReply } from "./chat-email.service";
import { sendToClient } from "./chat-send.service";
import type { Origin, ToolDef } from "./rute-tools.service";
import { sendMessage } from "./whatsapp.service";
import { callConversation, continueCall } from "./whatsapp-call.service";

/**
 * Envios externos pelo conector. Só valem para conexões MCP (o assistente embutido e os robôs de atendimento
 * continuam sem enviar sozinhos) e o destinatário vem sempre do cadastro ou de uma conversa que já existe.
 * A aprovação da pessoa é responsabilidade do aplicativo conectado; no Primários ela é obrigatória.
 * Nascem DESLIGADOS: só existem com LEGALOS_MCP_SEND=1 no servidor. Sem a chave, vale a regra de sempre
 * (mensagem a cliente só por proposta).
 */
const APPROVAL = "ENVIO EXTERNO, sem desfazer: só chame depois que a pessoa ler o destinatário e o texto e aprovar.";

function assertExternalClient(origin: Origin) {
  if (origin.via !== "MCP") throw new ForbiddenError("Este envio só está disponível pelo conector MCP, com aprovação da pessoa.");
}
function exactlyOne(a: { clientId?: string; conversationId?: string }) {
  if (Boolean(a.clientId) === Boolean(a.conversationId)) throw new ValidationError("Informe clientId ou conversationId (apenas um).");
}

const whatsappInput = z.object({
  clientId: z.uuid().optional(), conversationId: z.uuid().optional(), caseId: z.uuid().optional(),
  text: z.string().trim().min(2).max(1000),
});
const emailInput = z.object({
  clientId: z.uuid().optional(), conversationId: z.uuid().optional(),
  subject: z.string().trim().max(200).optional(), text: z.string().trim().min(2).max(20000),
});

async function whatsapp(ctx: TenantContext, raw: Record<string, unknown>, origin: Origin) {
  assertExternalClient(origin);
  const a = whatsappInput.parse(raw);
  exactlyOne(a);
  const r = a.clientId
    ? await sendToClient(ctx, { clientId: a.clientId, caseId: a.caseId, text: a.text })
    : await sendMessage(ctx, a.conversationId!, a.text);
  // O serviço devolve falha como situação; aqui ela precisa virar erro para ninguém achar que foi.
  if (r.status !== "SENT") throw new ConflictError(r.error || "O WhatsApp não confirmou o envio. Confira a conversa antes de repetir.");
  return { enviado: true, canal: "WhatsApp" };
}

const audioField = z.string().min(100).max(1_800_000);
const callInput = z.object({ conversationId: z.uuid(), audio: audioField, conversar: z.boolean().optional() });
async function call(ctx: TenantContext, raw: Record<string, unknown>, origin: Origin) {
  assertExternalClient(origin);
  const a = callInput.parse(raw);
  return callConversation(ctx, a.conversationId, a.audio, a.conversar);
}

const speakInput = z.object({ ligacaoId: z.uuid(), audio: audioField, encerrar: z.boolean().optional() });
async function speak(ctx: TenantContext, raw: Record<string, unknown>, origin: Origin) {
  assertExternalClient(origin);
  const a = speakInput.parse(raw);
  return continueCall(ctx, a.ligacaoId, a.audio, Boolean(a.encerrar));
}

async function email(ctx: TenantContext, raw: Record<string, unknown>, origin: Origin) {
  assertExternalClient(origin);
  const a = emailInput.parse(raw);
  exactlyOne(a);
  if (a.clientId) {
    if (!a.subject) throw new ValidationError("Informe o assunto do e-mail.");
    await sendClientEmail(ctx, { clientId: a.clientId, subject: a.subject, text: a.text });
  } else await sendEmailReply(ctx, a.conversationId!, { text: a.text, key: randomUUID(), approvedByHuman: true });
  return { enviado: true, canal: "E-mail" };
}

const defs = [
  { name: "enviar_whatsapp", title: "Enviar WhatsApp", permission: "whatsapp:write" as const, schema: whatsappInput, run: whatsapp,
    description: `Envia uma mensagem de WhatsApp pelo número do escritório, para o telefone do cadastro do cliente (clientId) ou numa conversa existente (conversationId). ${APPROVAL}` },
  { name: "enviar_email", title: "Enviar e-mail", permission: "whatsapp:write" as const, schema: emailInput, run: email,
    description: `Envia um e-mail pela caixa do escritório: novo, para o e-mail do cadastro do cliente (clientId + subject), ou resposta num atendimento de e-mail existente (conversationId). ${APPROVAL}` },
];
/** Ligação tem chave própria, além da de envio: nasce desligada. */
const callDefs = process.env.LEGALOS_WHATSAPP_CALLS === "1" ? [
  { name: "ligar_whatsapp", title: "Ligar pelo WhatsApp", permission: "whatsapp:write" as const, schema: callInput, run: call, returnsAudio: true,
    description: `Liga pelo WhatsApp (número conectado por QR-Code) para o contato de uma conversa existente e fala o áudio enviado (base64 de PCM 16 bits, mono, 16 kHz, até 40 s). Com conversar=true, escuta a resposta e a devolve como áudio, mantendo a ligação para falar_na_ligacao. Feita para o aplicativo conectado, que gera e entende o áudio. ${APPROVAL}` },
  { name: "falar_na_ligacao", title: "Falar na ligação", permission: "whatsapp:write" as const, schema: speakInput, run: speak, returnsAudio: true,
    description: `Fala o próximo áudio numa ligação aberta por ligar_whatsapp e devolve a resposta da pessoa; encerrar=true fala e desliga. ${APPROVAL}` },
] : [];
export const MESSAGE_TOOLS: ToolDef[] = (process.env.LEGALOS_MCP_SEND === "1" ? [...defs, ...callDefs] : []).map((d) => ({ ...d, scope: "execute", input: z.toJSONSchema(d.schema, { io: "input" }) as ToolDef["input"] }));
