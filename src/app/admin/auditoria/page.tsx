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
import { Empty, Table } from "../developer/_components/ui";

export const metadata: Metadata = { title: "Administração — auditoria" };
export const dynamic = "force-dynamic";

type SP = { acao?: string; resultado?: string; admin?: string };

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { pc } = await requirePlatform();
  const sp = await searchParams;
  const result = sp.resultado === "FAILURE" || sp.resultado === "DENIED" || sp.resultado === "SUCCESS" ? sp.resultado : undefined;
  const rows = await listPlatformAudit(pc, { action: sp.acao, result, platformOnly: sp.admin === "1", take: 150 });
  return (
    <div>
      <PageHeader title="Auditoria" description="Últimos eventos de todos os escritórios: quem, quando, o quê e de onde. Os detalhes internos de cada evento não são exibidos aqui." />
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
        {sp.acao || sp.resultado || sp.admin ? <Link href="/admin/auditoria" className={buttonVariants({ variant: "ghost" })}>Limpar</Link> : null}
      </form>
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
                <td className="text-muted">{r.organizationName ?? "—"}</td>
                <td className="text-muted">{r.userEmail ?? "—"}</td>
                <td className="text-muted">{r.ipAddress ?? "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
