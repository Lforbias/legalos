import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { AUDIT_RESULT, AUDIT_SUBJECTS, describeAudit } from "@/lib/audit-labels";
import { listActiveMembers } from "@/server/services/members";
import { formatDateTime } from "@/lib/dates/format";
import { can } from "@/server/context";
import { listAuditLogs } from "@/server/services/dashboard.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Auditoria" };
const PAGE_SIZE = 25;

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ page?: string; assunto?: string; pessoa?: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "audit:read")) return <AccessDenied />;
  const sp = await searchParams;
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const people = await listActiveMembers(ctx);
  const subject = AUDIT_SUBJECTS.find((s) => s.key === sp.assunto);
  const person = people.find((p) => p.id === sp.pessoa);
  const { total, rows } = await listAuditLogs(ctx, { page, pageSize: PAGE_SIZE, prefixes: subject?.prefixes, userId: person?.id });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(subject || person);

  return (
    <div className="space-y-3">
      <form key={`${subject?.key}|${person?.id}`} className="flex flex-wrap items-end gap-2" role="search">
        <div>
          <label htmlFor="assunto" className="mb-1 block text-xs text-muted">Assunto</label>
          <Select key={subject?.key ?? ""} id="assunto" name="assunto" defaultValue={subject?.key ?? ""} className="w-64">
            <option value="">Todos os assuntos</option>
            {AUDIT_SUBJECTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="pessoa" className="mb-1 block text-xs text-muted">Pessoa</label>
          <Select key={person?.id ?? ""} id="pessoa" name="pessoa" defaultValue={person?.id ?? ""} className="w-56">
            <option value="">Todas as pessoas</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Filtrar
        </button>
        {filtered ? <Link href="/configuracoes/auditoria" className={buttonVariants({ variant: "ghost" })}>Limpar filtro</Link> : null}
      </form>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Quando</th>
                <th className="px-4 py-2 font-medium">Usuário</th>
                <th className="px-4 py-2 font-medium">O que fez</th>
                <th className="px-4 py-2 font-medium">Resultado</th>
                <th className="px-4 py-2 font-medium">Origem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-xs text-muted">{formatDateTime(r.createdAt, organization.timezone)}</td>
                  <td className="px-4 py-2">{r.user?.name ?? <span className="text-muted">Sistema</span>}</td>
                  <td className="px-4 py-2" title={r.action}>{describeAudit(r.action)}</td>
                  <td className="px-4 py-2">
                    <Badge tone={r.result === "SUCCESS" ? "success" : r.result === "DENIED" ? "warning" : "danger"}>{AUDIT_RESULT[r.result] ?? r.result}</Badge>
                  </td>
                  <td className="px-4 py-2 text-xs text-muted">{r.ipAddress ?? "—"}</td>
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted">
                    Nenhum evento encontrado.
                    {filtered ? <> <Link href="/configuracoes/auditoria" className="text-primary-text underline">Limpar filtro</Link></> : null}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
      <Pagination basePath="/configuracoes/auditoria" params={{ assunto: subject?.key, pessoa: person?.id }} param="page" noun={["evento", "eventos"]} page={page} pages={pages} total={total} pageSize={PAGE_SIZE} />
    </div>
  );
}
