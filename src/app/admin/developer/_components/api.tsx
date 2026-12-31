import { SunsetForm } from "@/modules/platform/wave10-controls";
import { sunsetCallers } from "@/server/services/platform-wave10.service";
import { ApiLimitForm } from "@/modules/platform/wave9-controls";
import { listApiLimits } from "@/server/services/platform-wave9.service";
import { recentApiCalls } from "@/server/services/platform-wave8.service";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { plural } from "@/lib/format/plural";
import { KeyLeakForm } from "@/modules/platform/key-leak-form";
import { RetryButton } from "@/modules/platform/developer-controls";
import { Kpi } from "@/modules/platform/admin-ui";
import { apiOverview } from "@/server/services/developer.service";
import { when, type PC } from "./shared";
import { Empty, Table } from "./ui";

export async function Api({ pc }: { pc: PC }) {
  const a = await apiOverview(pc);
  const calls = await recentApiCalls(pc);
  const limits = await listApiLimits(pc);
  const sunsets = await sunsetCallers(pc);
  return (
    <>
      <Card>
        <CardHeader title="Chaves de API" description="Contagens em todos os escritórios. Nenhuma chave (nem prefixo) é exibida." />
        <CardBody className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Ativas" value={a.keys.active} />
            <Kpi label="Revogadas" value={a.keys.revoked} />
            <Kpi label="Vencidas" value={a.keys.expired} />
            <Kpi label="Ativas sem uso há 30 dias" value={a.keys.unused30} />
          </div>
          {a.keys.byOrg.length ? (
            <ul className="grid gap-1 sm:grid-cols-2">{a.keys.byOrg.map((o, i) => <li key={i}>{o.organization}: <strong>{o.active}</strong> ativa(s) · último uso {when(o.lastUsedAt)}</li>)}</ul>
          ) : <p className="text-muted">Nenhum escritório com chave ativa.</p>}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Limite por escritório" description="Padrão: 120 chamadas por minuto em cada chave. Aqui dá para apertar o total de um escritório." />
        <CardBody><ApiLimitForm offices={limits.offices} limits={limits.limits} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Partes da API que vão sair" description="Quem chamar passa a receber o aviso nos cabeçalhos Deprecation e Sunset. Nada é desligado sozinho." />
        <CardBody><SunsetForm items={sunsets} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Chamadas recentes da API" description="Só método, caminho e resposta. Guardadas por 14 dias; o corpo nunca é registrado." />
        <CardBody className="text-sm">
          {calls.length === 0 ? <p className="text-muted">Nenhuma chamada registrada.</p> : (
            <ul className="max-h-80 divide-y divide-border overflow-y-auto">
              {calls.map((c) => <li key={c.id} className="flex flex-wrap justify-between gap-2 py-1"><span><Badge tone={c.status < 400 ? "success" : "danger"}>{c.status}</Badge> {c.method} <span className="break-all">{c.path}</span></span><span className="text-muted">{c.organization} · {formatDateTime(c.createdAt)}</span></li>)}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Chave vazada" description="Apareceu uma chave em código, mensagem ou planilha? Desative aqui: os donos do escritório e quem criou a chave são avisados." />
        <CardBody className="text-sm">
          <KeyLeakForm />
          <p className="mt-2 text-xs text-muted">Quem encontrar a chave também pode desativá-la enviando-a para /api/security/leaked-key. Não há busca automática em sites de terceiros.</p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Webhooks" description="Endereços de saída dos escritórios e a fila de entregas." />
        <CardBody className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Endereços" value={a.webhooks.endpoints} hint={`${a.webhooks.disabled} ${plural(a.webhooks.disabled, "desligado", "desligados")}`} />
            <Kpi label="Entregues (7 d)" value={a.webhooks.delivered7} />
            <Kpi label="Falhas (7 d)" value={a.webhooks.failed7} />
            <Kpi label="Na fila" value={a.webhooks.pending} hint={a.webhooks.overdue ? `${a.webhooks.overdue} ${plural(a.webhooks.overdue, "atrasada", "atrasadas")}` : undefined} />
          </div>
          {a.webhooks.problems.length ? null : <p className="text-muted">Nenhum webhook com problema.</p>}
        </CardBody>
        {a.webhooks.problems.length ? (
          <Table caption="Webhooks com problema" head={["Escritório", "Nome", "Servidor", "Situação", "Falhas seguidas", "Último sucesso"]}>
            {a.webhooks.problems.map((p, i) => (
              <tr key={i}>
                <td>{p.organization}</td>
                <td>{p.name}</td>
                <td className="text-muted">{p.host}</td>
                <td>{p.enabled ? <Badge tone="warning">instável</Badge> : <Badge tone="danger">desligado</Badge>} {p.disabledReason ? <span className="text-xs text-muted">{p.disabledReason}</span> : null}</td>
                <td>{p.failures}</td>
                <td className="text-muted">{when(p.lastSuccessAt)}</td>
              </tr>
            ))}
          </Table>
        ) : null}
      </Card>
      <Card>
        <CardHeader title="Entregas que falharam" description="Reenviar recoloca na fila (só se o webhook do escritório estiver ligado)." />
        {a.webhooks.failedDeliveries.length === 0 ? <Empty>Nenhuma entrega com falha.</Empty> : (
          <Table caption="Entregas com falha" head={["Quando", "Escritório", "Evento", "Tentativas", "Resposta", "Ação"]}>
            {a.webhooks.failedDeliveries.map((f) => (
              <tr key={f.id}>
                <td className="text-muted">{formatDateTime(f.createdAt)}</td>
                <td>{f.organization}</td>
                <td>{f.eventType}</td>
                <td>{f.attempts}</td>
                <td className="text-xs text-muted">{f.statusCode ? `HTTP ${f.statusCode} ` : ""}{f.error ?? ""}</td>
                <td>{f.retryable ? <RetryButton id={f.id} kind="delivery" /> : <span className="text-xs text-muted">webhook desligado</span>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader title="Fila de e-mails" description="Só situação e tipo. Destinatário, assunto e texto não aparecem aqui." />
        <CardBody className="text-sm"><p className="flex flex-wrap gap-6">{Object.entries(a.mail.byStatus).length ? Object.entries(a.mail.byStatus).map(([s, n]) => <span key={s}>{s}: <strong>{n}</strong></span>) : <span className="text-muted">Fila vazia.</span>}</p></CardBody>
        {a.mail.failed.length ? (
          <Table caption="E-mails com falha" head={["Quando", "Tipo", "Tentativas", "Erro", "Ação"]}>
            {a.mail.failed.map((m) => (
              <tr key={m.id}>
                <td className="text-muted">{formatDateTime(m.createdAt)}</td>
                <td>{m.kind}</td>
                <td>{m.attempts}</td>
                <td className="text-xs text-muted">{m.error ?? ""}</td>
                <td><RetryButton id={m.id} kind="mail" /></td>
              </tr>
            ))}
          </Table>
        ) : null}
      </Card>
    </>
  );
}
