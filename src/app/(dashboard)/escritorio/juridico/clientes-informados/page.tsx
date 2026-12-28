import Link from "next/link";
import { MessageCircleHeart } from "lucide-react";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { ClientUpdateCard } from "@/modules/client-updates/client-updates-ui";
import { SendToClient } from "@/modules/whatsapp/send-to-client";
import { can } from "@/server/context";
import { listPendingClientUpdates, refreshClientUpdates, silentClients, SILENT_DAYS } from "@/server/services/client-updates.service";
import { requireTenant } from "@/server/session";
import type { Metadata } from "next";
import { IntimacoesTabs } from "@/modules/intimacoes/tabs";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Clientes informados" };

export default async function ClientesInformadosPage() {
  const { ctx, organization } = await requireTenant();
  const dept = DEPARTMENTS.juridico;
  if (!can(ctx, "cases:read")) return null;
  await refreshClientUpdates(ctx, organization.name);
  const [pending, silent] = await Promise.all([listPendingClientUpdates(ctx), can(ctx, "clients:read") ? silentClients(ctx) : Promise.resolve([])]);
  const canSend = can(ctx, "whatsapp:write") && can(ctx, "clients:read");
  return (
    <>
      <IntimacoesTabs ctx={ctx} current="informados" />
      <DepartmentHeader icon={MessageCircleHeart} color={dept.color} title="Clientes informados" description="A cada movimentação importante, a mensagem para o cliente já vem pronta em português simples. Revise e envie pelo WhatsApp do escritório: nada sai sem aprovação." />
      <div className="space-y-6">
        <Card>
          <CardHeader title={`Mensagens prontas para enviar (${pending.length})`} description="Sentença, acórdão, audiência, acordo, liminar, alvará, bloqueio, perícia, suspensão e arquivamento dos últimos 30 dias." />
          <CardBody className="space-y-3">
            {pending.length ? pending.map((p) => <ClientUpdateCard key={p.id} item={p} canSend={canSend} />) : <p className="text-sm text-muted">Nenhuma mensagem pendente. Quando um processo de cliente andar, a sugestão aparece aqui.</p>}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={`Clientes sem notícia há mais de ${SILENT_DAYS} dias (${silent.length})`} description="Clientes com processo ativo que não recebem mensagem do escritório pelo WhatsApp há muito tempo (ou nunca)." />
          <CardBody>
            {silent.length ? (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead className="text-left text-xs text-muted"><tr><th className="py-1 font-medium">Cliente</th><th className="py-1 font-medium">Processos ativos</th><th className="py-1 font-medium">Último contato</th>{canSend ? <th className="py-1"><span className="sr-only">Ação</span></th> : null}</tr></thead>
                <tbody>
                  {silent.map((c) => (
                    <tr key={c.id} className="border-t border-border">
                      <td className="py-1.5"><Link className="text-primary-text hover:underline" href={`/clientes/${c.id}`}>{c.name}</Link>{!c.hasPhone ? <span className="ml-2 text-xs text-warning">sem telefone</span> : null}</td>
                      <td className="py-1.5">{c.cases}</td>
                      <td className="py-1.5 text-muted">{c.lastContactAt ? formatDateTime(c.lastContactAt, ctx.timezone) : "nunca"}</td>
                      {canSend ? <td className="py-1.5 pl-2 text-right"><SendToClient compact source="client" label="Enviar notícia" target={{ clientId: c.id, name: c.name, blockedReason: c.hasPhone ? null : "cadastre o telefone para enviar.", suggested: `Olá, ${c.name.trim().split(/\s+/)[0]}! Aqui é da equipe do ${organization.name}. Passando para dar notícias: seguimos acompanhando o seu processo e avisaremos sobre os próximos passos. Qualquer dúvida, é só responder esta mensagem.` }} /></td> : null}
                    </tr>
                  ))}
                </tbody>
              </table></div>
            ) : <p className="text-sm text-muted">Todos os clientes com processo ativo receberam notícia recentemente.</p>}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
