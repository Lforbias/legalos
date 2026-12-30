import "server-only";
import { z } from "zod";
import { db, uid } from "./store";

/**
 * Pedido de demonstração feito pela consulta pública, com ou sem conta. Entra no funil do Comercial com
 * a etiqueta "origem:consulta". Grava só o que a pessoa digitou: nunca o que ela consultou.
 */
export const CONSENTIMENTO_DEMO =
  "Autorizo o LegalOS a usar estes dados para falar comigo sobre a demonstração. Posso pedir a exclusão a qualquer momento.";

const opcional = (max: number) => z.string().trim().max(max).default("");

export const pedidoDemoSchema = z.object({
  nome: z.string().trim().min(2, "Informe seu nome.").max(100),
  email: z.email("Informe um e-mail válido.").max(254).transform((s) => s.toLowerCase()),
  whatsapp: opcional(30).refine((s) => !s || /^[\d\s()+.-]{8,30}$/.test(s), "Confira o número de WhatsApp."),
  escritorio: opcional(150),
  aceite: z.literal("on", "Marque a autorização para podermos falar com você."),
});

export type PedidoDemo = z.infer<typeof pedidoDemoSchema>;

/** `memberId` vem só da sessão da conta pública, nunca do e-mail digitado. */
export async function pedirDemoConsulta(p: PedidoDemo, memberId: string | null): Promise<void> {
  const tag = "origem:consulta";
  const nota = `Pediu demonstração pela consulta pública do LegalOS: ${p.nome}, ${p.email}${p.whatsapp ? `, WhatsApp ${p.whatsapp}` : ""}${p.escritorio ? `, escritório ${p.escritorio}` : ""}. Aceite em ${new Date().toISOString()}: "${CONSENTIMENTO_DEMO}"`;
  await db.$transaction(async (t) => {
    // Dois envios juntos do mesmo e-mail não criam dois cadastros.
    await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.email}))`;
    const atual = await t.comProspect.findFirst({ where: { email: p.email, deletedAt: null }, select: { id: true, tags: true } });
    if (atual) {
      // Formulário sem confirmação de e-mail: não sobrescreve o cadastro, só anota.
      if (!atual.tags.includes(tag)) await t.comProspect.update({ where: { id: atual.id }, data: { tags: { push: tag } } });
      await t.comActivity.create({ data: { prospectId: atual.id, kind: "NOTA", summary: nota } });
    } else {
      await t.comProspect.create({
        data: {
          name: p.escritorio || p.nome,
          email: p.email,
          whatsapp: p.whatsapp || null,
          tags: [tag],
          stage: "QUALIFICADO",
          notes: nota,
          contacts: { create: { name: p.nome, email: p.email, phone: p.whatsapp || null, isDecisionMaker: false } },
          activities: { create: { kind: "NOTA", summary: nota } },
        },
      });
    }
    if (!atual?.tags.includes(tag))
      await t.$executeRaw`INSERT INTO audience_events(id,member_id,origin,kind) VALUES(${uid()}::uuid,${memberId}::uuid,'busca','demo')`;
    if (memberId) await t.$executeRaw`UPDATE audience_members SET converted_at=coalesce(converted_at,now()) WHERE id=${memberId}::uuid`;
  });
}
