import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/dates/format";
import { Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { integrationsHealth } from "@/server/services/platform.service";
import { Empty, FlagList, SectionNav, Table } from "../developer/_components/ui";

export const metadata: Metadata = { title: "Administração — saúde e integrações" };
export const dynamic = "force-dynamic";

const status = (s: string | null) => (s === "OK" ? <Badge tone="success">ok</Badge> : s === "ERROR" ? <Badge tone="danger">erro</Badge> : <Badge tone="neutral">nunca rodou</Badge>);

export default async function HealthPage() {
  const { pc } = await requirePlatform();
  const h = await integrationsHealth(pc);
  const rows = [
    ...h.djen.map((d) => ({ kind: "DJEN", org: d.organization, label: d.label, enabled: d.enabled, at: d.lastSyncAt, status: d.lastStatus, msg: d.lastMessage })),
    ...h.mni.map((d) => ({ kind: `PJe ${d.jtr}`, org: d.organization, label: d.label, enabled: d.enabled, at: d.lastSyncAt, status: d.lastStatus, msg: d.lastMessage })),
  ];
  return (
    <div>
      <PageHeader title="Saúde e integrações" description="Estado do sistema e das integrações de todos os escritórios. Só mostra se cada chave está configurada, nunca o valor." />
      <div className="space-y-6">
        <SectionNav label="Seções de saúde" groups={[{ links: [["sistema", "Sistema"], ["certificados", "Certificados digitais"], ["intimacoes", "Captura de intimações"]] }]} />
        <Card id="sistema" className="scroll-mt-24">
          <CardHeader title="Sistema" />
          <CardBody className="space-y-3 text-sm">
            <p className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Banco de dados: {h.system.database ? <Badge tone="success">responde</Badge> : <Badge tone="danger">fora do ar</Badge>}</span>
              <span>Migrações: {h.system.migrations ? <Badge tone="success">aplicadas</Badge> : <Badge tone="danger">pendentes</Badge>}</span>
            </p>
            <FlagList flags={h.system.flags} />
          </CardBody>
        </Card>
        <Card id="certificados" className="scroll-mt-24">
          <CardHeader title="Certificados digitais" description="Contagem em todos os escritórios (sem nomes nem titulares)." />
          <CardBody className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Válidos" value={h.certificates.active} />
            <Kpi label="Vencem em 30 dias" value={h.certificates.expiring30} />
            <Kpi label="Vencidos (não revogados)" value={h.certificates.expired} />
            <Kpi label="Escritórios com DataJud ligado" value={h.datajudOrgs} />
          </CardBody>
        </Card>
        <Card id="intimacoes" className="scroll-mt-24">
          <CardHeader title="Captura de intimações" description="DJEN por OAB e PJe/MNI por tribunal, com o resultado da última verificação." />
          {rows.length === 0 ? (
            <Empty>Nenhum monitoramento cadastrado.</Empty>
          ) : (
            <Table caption="Integrações de captura" head={["Tipo", "Escritório", "Nome", "Ligado", "Última verificação", "Resultado"]}>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.kind}</td>
                  <td>{r.org}</td>
                  <td className="text-muted">{r.label}</td>
                  <td>{r.enabled ? "sim" : "não"}</td>
                  <td className="text-muted">{r.at ? formatDateTime(r.at) : "—"}</td>
                  <td>{status(r.status)} {r.status === "ERROR" && r.msg ? <span className="text-xs text-muted">{r.msg}</span> : null}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </div>
  );
}
