import { affectedByError } from "@/server/services/platform-wave12.service";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { Kpi } from "@/modules/platform/admin-ui";
import { ErrorIssueControl } from "@/modules/platform/people-controls";
import { errorFingerprint, errorIssues } from "@/server/services/platform-errors.service";
import { errorsOverview } from "@/server/services/developer.service";
import { when, type PC } from "./shared";
import { Empty, Table } from "./ui";

export async function Erros({ pc }: { pc: PC }) {
  const [e, issues] = await Promise.all([errorsOverview(pc), errorIssues(pc)]);
  const affected = await affectedByError(pc);
  return (
    <>
      <Card>
        <CardHeader title="Quem foi afetado" description="Erros dos últimos 30 dias pelo número de escritórios ligados a eles (pela trilha ou por um reporte). Zero quer dizer que não deu para ligar." />
        <CardBody className="text-sm">{affected.length === 0 ? <p className="text-muted">Nenhum erro no período.</p> : <ul className="divide-y divide-border">{affected.map((a) => <li key={a.source + a.message} className="flex flex-wrap justify-between gap-2 py-1"><span className="min-w-0 break-words">{a.source}: {a.message}</span><span className="text-muted">{a.offices} escritórios · {a.times} vezes</span></li>)}</ul>}</CardBody>
      </Card>
      <Card>
        <CardHeader title="Erros inesperados" description="Falhas que o sistema não soube tratar (ações e rotinas). A mensagem é mascarada; não há pilha nem dados do escritório. O código de referência (ref.) é o mesmo que o usuário vê na tela." />
        <CardBody className="text-sm">
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Kpi label="Últimas 24 h" value={e.total24} />
            <Kpi label="Últimos 7 dias" value={e.total7} />
          </div>
          {e.groups.length ? null : <p className="mt-4 text-muted">Nenhum erro nos últimos 7 dias.</p>}
        </CardBody>
        {e.groups.length ? (
          <Table caption="Erros mais frequentes" head={["Vezes", "Origem", "Mensagem", "Última", "Situação e responsável"]}>
            {e.groups.map((g, i) => (
              <tr key={i}>
                <td className="font-medium">{g.count}</td>
                <td>{g.source}</td>
                <td className="text-xs">{g.message}</td>
                <td className="text-muted">{when(g.lastAt)}</td>
                <td>
                  {issues.get(errorFingerprint(g.source, g.message))?.reopenedAt ? <Badge tone="danger" className="mb-1">voltou</Badge> : null}
                  <ErrorIssueControl key={issues.get(errorFingerprint(g.source, g.message))?.status ?? "OPEN"} source={g.source} message={g.message} status={issues.get(errorFingerprint(g.source, g.message))?.status ?? "OPEN"} ownerName={issues.get(errorFingerprint(g.source, g.message))?.ownerName ?? ""} />
                </td>
              </tr>
            ))}
          </Table>
        ) : null}
      </Card>
      <Card>
        <CardHeader title="Erros recentes" />
        {e.recent.length === 0 ? <Empty>Nada registrado.</Empty> : (
          <Table caption="Erros recentes" head={["Quando", "Origem", "Ref.", "Mensagem"]}>
            {e.recent.map((r) => (
              <tr key={r.id}>
                <td className="text-muted">{formatDateTime(r.createdAt)}</td>
                <td>{r.source}</td>
                <td className="font-mono text-xs">{r.correlationId ? r.correlationId.slice(0, 8) : "—"}</td>
                <td className="text-xs">{r.message}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader title="Acessos negados e falhas" description="Eventos de auditoria com resultado negado ou falho, de todos os escritórios." action={<Link href="/admin/auditoria" className="text-sm underline">Abrir a auditoria completa</Link>} />
        <AuditTable rows={e.flagged} empty="Nenhum evento negado ou com falha." />
      </Card>
      <Card>
        <CardHeader title="Ações do administrador da plataforma" description="O que foi feito neste painel e na administração." />
        <AuditTable rows={e.platformActions} empty="Nenhuma ação registrada." />
      </Card>
    </>
  );
}

function AuditTable({ rows, empty }: { rows: Awaited<ReturnType<typeof errorsOverview>>["flagged"]; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <Table caption="Eventos de auditoria" head={["Quando", "Ação", "Resultado", "Escritório", "Usuário", "IP"]}>
      {rows.map((r) => (
        <tr key={r.id}>
          <td className="text-muted">{formatDateTime(r.createdAt)}</td>
          <td>{r.action}</td>
          <td>{r.result === "SUCCESS" ? <Badge tone="success">sucesso</Badge> : r.result === "DENIED" ? <Badge tone="warning">negado</Badge> : <Badge tone="danger">falha</Badge>}</td>
          <td>{r.organizationName ?? "—"}</td>
          <td className="text-muted">{r.userEmail ?? "—"}</td>
          <td className="text-muted">{r.ipAddress ?? "—"}</td>
        </tr>
      ))}
    </Table>
  );
}
