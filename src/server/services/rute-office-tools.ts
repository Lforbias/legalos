import { z } from "zod";
import guide from "@/config/system-guide.json";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan } from "@/server/context";
import { appUrl } from "./auth.service";
import { assertCaseVisible } from "./case.service";
import { getClient } from "./client.service";
import { listPendingHearings } from "./hearing-outcome.service";
import { read } from "./rute-full-tools";
import type { ToolDef } from "./rute-tools.service";
import { listSignatures } from "./signature.service";

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const OFFICE_TOOLS: ToolDef[] = [
  read("como_usar_o_sistema", "Como usar o LegalOS", "ai:use", "Manual do LegalOS: para que serve cada tela e o passo a passo. Use quando a pergunta for 'como faço', 'onde fica' ou 'o sistema faz'. Informe palavras do assunto em q (ex.: prazo, fatura, assinatura).", z.object({ q: z.string().trim().min(2).max(80) }), async (_ctx, a) => {
    const words = fold(a.q).split(/\s+/).filter((w) => w.length > 2);
    const hits = guide
      .map((g) => {
        const head = fold(`${g.funcionalidade} ${g.departamento}`);
        const body = fold(`${g.paraQue} ${g.passos.join(" ")}`);
        return { g, score: words.reduce((n, w) => n + (head.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0) };
      })
      .filter((h) => h.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, 6)
      .map((h) => ({ ...h.g, endereco: appUrl(h.g.tela) }));
    return { resultados: hits, observacao: hits.length ? "Algumas telas dependem de permissão ou de conexão externa configurada." : "Nada encontrado no manual. Tente outra palavra." };
  }),
  read("listar_assinaturas", "Listar assinaturas", "documents:read", "Pedidos de assinatura, com situação (pendente, assinado, recusado, cancelado ou expirado) e link da tela. Filtre por cliente, processo ou situação.", z.object({ clientId: z.uuid().optional(), caseId: z.uuid().optional(), status: z.enum(["PENDING", "SIGNED", "REFUSED", "CANCELED", "EXPIRED", "overdue"]).optional(), limit: z.number().int().min(1).max(50).default(20) }), async (ctx, a) => {
    const rows = await listSignatures(ctx, { clientId: a.clientId, caseId: a.caseId, status: a.status as never, take: 200 });
    return {
      total: rows.length, tem_mais: rows.length > a.limit, tela: appUrl("/assinaturas"),
      pedidos: rows.slice(0, a.limit).map((r) => ({ id: r.id, titulo: r.title, situacao: r.status, signatario: r.signerName, enviado_em: r.sentAt?.toISOString() ?? null, documento_assinado_id: r.signedDocumentId ?? null })),
    };
  }),
  read("audiencias_sem_resultado", "Audiências sem resultado", "deadlines:read", "Audiências já realizadas nos últimos dias, suas ou sem responsável, que ainda não têm resultado registrado. Use antes de propor_resultado_audiencia.", z.object({}), async (ctx) => ({ audiencias: await listPendingHearings(ctx) })),
  read("link_para_anexar", "Link para anexar arquivo", "documents:write", "Devolve o endereço da tela onde a pessoa anexa um arquivo ao processo OU ao cliente. A IA não envia o arquivo: entregue o link para a pessoa.", z.object({ caseId: z.uuid().optional(), clientId: z.uuid().optional() }), async (ctx, a) => {
    assertCan(ctx, "documents:write");
    if (Boolean(a.caseId) === Boolean(a.clientId)) throw new ValidationError("Informe o processo OU o cliente.");
    if (a.caseId) {
      await assertCaseVisible(ctx, a.caseId);
      const c = await db.case.findFirst({ where: { id: a.caseId, organizationId: ctx.organizationId, deletedAt: null }, select: { title: true } });
      if (!c) throw new NotFoundError("Processo não encontrado.");
      return { destino: c.title, link: appUrl(`/processos/${a.caseId}?aba=documentos`) };
    }
    const c = await getClient(ctx, a.clientId as string);
    return { destino: c.name, link: appUrl(`/clientes/${c.id}`) };
  }),
];
