import { AuditStreamForm, ConfirmIdentity } from "@/modules/platform/wave10-controls";
import { auditStream, CONFIRM_MINUTES, confirmedUntil } from "@/server/services/platform-wave10.service";
import { changesBeforeAfter } from "@/server/services/platform-wave8.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { requirePlatform } from "@/server/platform";
import { listPlatformAudit } from "@/server/services/platform.service";
import { CHAIN_PROBLEM_LABEL, lastAuditChainCheck } from "@/server/services/platform-audit-chain.service";
import { AccessReviewButton } from "@/modules/platform/ops-controls";
import { ACCESS_REVIEW_DAYS, accessReview } from "@/server/services/platform-ops.service";
import { verifyAuditChainAction } from "./actions";
import { Empty, Table } from "../developer/_components/ui";

export const metadata: Metadata = { title: "Administração — auditoria" };
export const dynamic = "force-dynamic";

type SP = { acao?: string; resultado?: string; admin?: string; usuario?: string; ip?: string; escritorio?: string };

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { pc } = await requirePlatform();
  const stream = await auditStream(pc);
  const confirmed = await confirmedUntil(pc);
  const sp = await searchParams;
  const result = sp.resultado === "FAILURE" || sp.resultado === "DENIED" || sp.resultado === "SUCCESS" ? sp.resultado : undefined;
  const rows = await listPlatformAudit(pc, { action: sp.acao, result, platformOnly: sp.admin === "1", userEmail: sp.usuario, ip: sp.ip, organizationName: sp.escritorio, take: 150 });
  const chain = await lastAuditChainCheck(pc);
  const changes = await changesBeforeAfter(pc);
  const review = await accessReview(pc);
  return (
    <div>
      <PageHeader title="Auditoria" description="Últimos eventos de todos os escritórios: quem, quando, o quê e de onde. Os detalhes internos de cada evento não são exibidos aqui." />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm" role="status">
          <Badge tone={!chain ? "warning" : chain.ok ? "success" : "danger"}>{!chain ? "Ainda não conferida" : chain.ok ? "Trilha íntegra" : "Trilha com falha"}</Badge>
          <div className="min-w-0 flex-1">
            <p>Cada evento é selado e ligado ao anterior: apagar ou alterar um deles aparece na conferência diária.</p>
            {chain ? <p className="text-muted">Última conferência em {formatDateTime(chain.checkedAt)} · {chain.total} {chain.total === 1 ? "evento selado" : "eventos selados"}. Eventos anteriores ao selo não entram.</p> : null}
            {chain && !chain.ok ? (
              <ul className="mt-1 text-danger">
                {chain.problems.map((p) => <li key={p.kind}>{CHAIN_PROBLEM_LABEL[p.kind]}: {p.count}{p.firstSeq !== null ? ` (a partir do selo ${p.firstSeq})` : ""}</li>)}
              </ul>
            ) : null}
          </div>
          <form action={verifyAuditChainAction}><button type="submit" className={buttonVariants({ variant: "secondary" })}>Conferir agora</button></form>
        </div>
      </Card>
      <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">Cópia automática fora do sistema {stream ? "(ligada)" : "(desligada)"}</summary>
        <div className="mt-2 space-y-2">
          <p className="text-muted">A cada rodada dos alertas, os eventos novos são enviados assinados para o seu endereço: ação, resultado, data e identificadores. Sem detalhes e sem IP.</p>
          {stream ? <p className="text-muted">Último evento enviado: {formatDateTime(stream.sentAt)}{stream.lastError ? ` · falha: ${stream.lastError}` : ""}</p> : null}
          <ConfirmIdentity until={confirmed} minutes={CONFIRM_MINUTES} />
          <AuditStreamForm url={stream?.url ?? ""} />
        </div>
      </details>
      {changes.length ? (
        <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
          <summary className="cursor-pointer font-medium">Antes e depois ({changes.length})</summary>
          <ul className="mt-2 divide-y divide-border">
            {changes.map((c) => <li key={c.id} className="py-1"><span className="text-muted">{formatDateTime(c.at)} · {c.by} · {c.action}</span><span className="block break-words">Antes: {c.from}</span><span className="block break-words">Depois: {c.to}</span></li>)}
          </ul>
        </details>
      ) : null}
      <Card className="mb-4 space-y-2 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={review.due ? "warning" : "success"}>{review.due ? "Revisão de acesso pendente" : "Acesso revisado"}</Badge>
          <p className="min-w-0 flex-1 text-muted">Quem administra a plataforma. {review.reviewedAt ? `Última conferência em ${formatDateTime(review.reviewedAt)}.` : "Nunca foi conferido."} Repita a cada {ACCESS_REVIEW_DAYS} dias.</p>
          <AccessReviewButton />
        </div>
        <ul className="divide-y divide-border">
          {review.admins.map((a) => <li key={a.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{a.name} <span className="break-all text-muted">{a.email}</span></span><span className="text-muted">{a.disabledAt ? "desativado" : a.lastLoginAt ? `último login ${formatDateTime(a.lastLoginAt)}` : "nunca entrou"}</span></li>)}
        </ul>
      </Card>
      <form method="get" className="mb-4 flex flex-wrap items-center gap-2" role="search" aria-label="Filtrar auditoria">
        <label htmlFor="acao" className="sr-only">Ação</label>
        <Input id="acao" name="acao" defaultValue={sp.acao ?? ""} placeholder="Ação (ex.: auth.login)" className="w-full sm:w-56" />
        <label htmlFor="resultado" className="sr-only">Resultado</label>
        <Select id="resultado" name="resultado" defaultValue={sp.resultado ?? ""} className="w-full sm:w-48">
          <option value="">Qualquer resultado</option>
          <option value="SUCCESS">Sucesso</option>
          <option value="FAILURE">Falha</option>
          <option value="DENIED">Negado</option>
        </Select>
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" name="admin" value="1" defaultChecked={sp.admin === "1"} className="h-4 w-4" /> Só ações de administração</label>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Filtrar</button>
        {sp.acao || sp.resultado || sp.admin || sp.usuario || sp.ip || sp.escritorio ? <Link href="/admin/auditoria" className={buttonVariants({ variant: "ghost" })}>Limpar</Link> : null}
      </form>
      <form action="/api/admin/exportar/auditoria" method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm" aria-label="Exportar por período">
        <label className="text-xs text-muted">De<Input type="date" name="de" required /></label>
        <label className="text-xs text-muted">Até<Input type="date" name="ate" required /></label>
        <button type="submit" className={buttonVariants({ variant: "ghost" })}>Exportar planilha</button>
      </form>
      <form action="/api/admin/exportar/arquivo" method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm" aria-label="Arquivo do mês">
        <label className="text-xs text-muted">Mês<Input type="month" name="mes" required /></label>
        <button type="submit" className={buttonVariants({ variant: "ghost" })}>Baixar arquivo compactado</button>
      </form>
      {sp.usuario || sp.ip || sp.escritorio ? <p className="mb-2 text-sm">Linha do tempo de <strong className="break-all">{sp.usuario ?? sp.ip ?? sp.escritorio}</strong>, do mais novo para o mais antigo.</p> : null}
      <Card>
        {rows.length === 0 ? (
          <Empty>Nenhum evento encontrado.</Empty>
        ) : (
          <Table caption="Eventos de auditoria" head={["Quando", "Ação", "Resultado", "Escritório", "Usuário", "IP"]}>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap tabular-nums">{formatDateTime(r.createdAt)}</td>
                <td className="font-mono text-xs">{r.action}</td>
                <td><Badge tone={r.result === "SUCCESS" ? "success" : r.result === "DENIED" ? "warning" : "danger"}>{r.result === "SUCCESS" ? "Sucesso" : r.result === "DENIED" ? "Negado" : "Falha"}</Badge></td>
                <td className="text-muted"><Trace param="escritorio" value={r.organizationName} /></td>
                <td className="text-muted"><Trace param="usuario" value={r.userEmail} /></td>
                <td className="text-muted"><Trace param="ip" value={r.ipAddress} /></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

function Trace({ param, value }: { param: "usuario" | "ip" | "escritorio"; value: string | null }) {
  if (!value) return <>—</>;
  return <Link href={`/admin/auditoria?${param}=${encodeURIComponent(value)}`} className="underline-offset-2 hover:underline" title="Ver a linha do tempo">{value}</Link>;
}
