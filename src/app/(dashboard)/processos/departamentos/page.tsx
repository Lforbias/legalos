import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { DepartmentNames } from "@/modules/cases/department-name";
import { can } from "@/server/context";
import { listCaseDepartments } from "@/server/services/case.service";
import { requireTenant } from "@/server/session";

export const metadata = { title: "Departamentos" };
export default async function DepartmentsPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "organization:manage") || !can(ctx, "cases:read")) return <AccessDenied />;
  const rows = await listCaseDepartments(ctx);
  return <div className="mx-auto max-w-3xl space-y-4">
    <Link href="/processos" className="text-sm text-muted hover:underline">Voltar para processos e casos</Link>
    <PageHeader title="Departamentos" description="Mude aqui os nomes dos departamentos. Responsáveis e sigilo continuam definidos em cada caso." />
    {rows.length ? <DepartmentNames rows={rows.map(({ id, name, area }) => ({ id, name, area }))} /> : <p className="text-sm text-muted">Salve o primeiro caso com uma área jurídica para criar seu departamento.</p>}
  </div>;
}
