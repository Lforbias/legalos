import { DiagnosticButton } from "@/modules/platform/wave12-controls";
import { diagnostics } from "@/server/services/platform-wave12.service";
import { RingSelect, RingVersions } from "@/modules/platform/wave11-controls";
import { agentFleet } from "@/server/services/platform-wave11.service";
import { MinimumVersionForm } from "@/modules/platform/wave9-controls";
import { agentVersions } from "@/server/services/platform-wave9.service";
import { RenewalStage, RetireButton } from "@/modules/platform/wave8-controls";
import { agentInstalls, expiringCertificates, PAIRING_DAYS, RENEWAL_STAGES } from "@/server/services/platform-wave8.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { formatDate, formatDateTime } from "@/lib/dates/format";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { platformBoxOverview } from "@/server/services/platform.service";
import { certificateDiary } from "@/server/services/platform-wave7.service";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Administração — Box Lab C" };
export const dynamic = "force-dynamic";

const certificateState: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  ACTIVE: { label: "Válido", tone: "success" },
  EXPIRING: { label: "Vence em até 30 dias", tone: "warning" },
  EXPIRED: { label: "Vencido", tone: "danger" },
  REVOKED: { label: "Revogado", tone: "neutral" },
};
const syncState: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  complete: { label: "Completa", tone: "success" },
  succeeded: { label: "Concluída", tone: "success" },
  partial: { label: "Parcial", tone: "warning" },
  failed: { label: "Falhou", tone: "danger" },
};
const coverageLabel = (value: string) => value === "complete" ? "completa" : value === "partial" ? "parcial" : "desconhecida";
const runtimeState = (runtime: { status: string; sessionState: string }) => {
  if (runtime.status !== "online") return { label: "Offline", tone: "danger" as const };
  if (runtime.sessionState === "authenticated") return { label: "Online · autenticado", tone: "success" as const };
  if (runtime.sessionState === "disabled") return { label: "Online · adaptador desativado", tone: "neutral" as const };
  if (runtime.sessionState === "closed") return { label: "Online · sessão fechada", tone: "warning" as const };
  if (runtime.sessionState === "unknown") return { label: "Online · estado desconhecido", tone: "neutral" as const };
  return { label: "Online · login necessário", tone: "warning" as const };
};

export default async function BoxLabAdminPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { pc } = await requirePlatform();
  const diag = await diagnostics(pc);
  const fleet = await agentFleet(pc);
  const versions = await agentVersions(pc);
  const q = (await searchParams).q?.trim() ?? "";
  const overview = await platformBoxOverview(pc);
  const diary = await certificateDiary(pc);
  const [renewals, installs] = await Promise.all([expiringCertificates(pc), agentInstalls(pc)]);
  const activeSyncOffices = overview.offices.filter((office) => office.latestSyncs.length > 0).length;
  const term = q.toLocaleLowerCase("pt-BR");
  const offices = term ? overview.offices.filter((office) => `${office.name} ${office.slug}`.toLocaleLowerCase("pt-BR").includes(term)) : overview.offices;
  return (
    <div className="space-y-6">
      <PageHeader title="Box Lab C" description="Operação judicial por escritório: runtimes conectados, certificados e sincronizações. São exibidos apenas metadados operacionais." />
      <section aria-label="Indicadores Box Lab C" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Escritórios monitorados" value={overview.totals.offices.toLocaleString("pt-BR")} />
        <Kpi label="Escritórios com sincronização" value={activeSyncOffices.toLocaleString("pt-BR")} />
        <Kpi label="Certificados válidos" value={overview.totals.certificates.toLocaleString("pt-BR")} />
        <Kpi label="Sincronizações (30 dias)" value={overview.totals.syncs30d.toLocaleString("pt-BR")} />
      </section>
      {overview.totals.expiringCertificates > 0 ? <Card className="border-warning/40 p-4 text-sm">{overview.totals.expiringCertificates} {plural(overview.totals.expiringCertificates, "certificado válido vence", "certificados válidos vencem")} nos próximos 30 dias.</Card> : null}

      <AdminSection title="Renovação de certificados">
        <Card className="p-4 text-sm">
          {renewals.length === 0 ? <p className="text-muted">Nenhum certificado vencendo nos próximos 45 dias.</p> : (
            <ul className="divide-y divide-border">
              {renewals.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>{c.office} <span className="text-muted">· vence em {formatDate(c.notAfter)}</span></span><RenewalStage id={c.id} stage={c.stage} stages={RENEWAL_STAGES} /></li>)}
            </ul>
          )}
        </Card>
      </AdminSection>
      <AdminSection title="Instalações do agente">
        <Card className="p-4 text-sm">
          {installs.length === 0 ? <p className="text-muted">Nenhum computador pareado.</p> : (
            <ul className="divide-y divide-border">
              {installs.map((i) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>{i.office} · {i.label} {i.old ? <Badge tone="warning">pareado há mais de {PAIRING_DAYS} dias</Badge> : null}<span className="block text-xs text-muted">último sinal {formatDateTime(i.seenAt)}{i.pairedAt ? ` · pareado em ${formatDate(i.pairedAt)}` : ""}</span></span><RetireButton id={i.id} label={i.label} /></li>)}
            </ul>
          )}
        </Card>
      </AdminSection>
      <AdminSection title="Versão mínima do agente">
        <Card className="space-y-3 p-4 text-sm">
          <p className="text-muted">Quem estiver abaixo aparece marcado. Nada é bloqueado. Agentes antigos ainda não informam a versão.</p>
          <MinimumVersionForm minimum={versions.minimum} />
          <ul className="divide-y divide-border">
            {versions.rows.map((r) => <li key={r.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{r.office} · {r.label}</span><span className="text-muted">{r.version ?? "versão não informada"} {r.old ? <Badge tone="warning">desatualizado</Badge> : null}</span></li>)}
          </ul>
        </Card>
      </AdminSection>

      <AdminSection title="Atualização em ondas e exame dos computadores">
        <Card className="space-y-3 p-4 text-sm">
          <p className="text-muted">Cada onda pode ter a própria versão mínima (vazio usa a geral). Comece pelo Teste, depois Pioneiros, depois Todos.</p>
          <RingVersions perRing={fleet.perRing} />
          <ul className="divide-y divide-border">
            {fleet.rows.map((r) => (
              <li key={r.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{r.office} · {r.label} <span className="text-muted">{r.version ?? "sem versão"}</span> {r.old ? <Badge tone="warning">desatualizado</Badge> : null} {r.checked === 0 ? <Badge tone="neutral">sem exame</Badge> : r.failed.length ? <Badge tone="danger">{r.failed.length} com problema</Badge> : <Badge tone="success">passou</Badge>}</span>
                  <RingSelect id={r.id} ring={r.ring} />
                </div>
                {r.failed.map((f) => <p key={f.label} className="text-muted"><strong>{f.label}:</strong> {f.fix}</p>)}
              </li>
            ))}
          </ul>
        </Card>
      </AdminSection>

      <AdminSection title="Diagnóstico do computador">
        <Card className="p-4 text-sm">
          {diag.length === 0 ? <p className="text-muted">Nenhuma instalação.</p> : (
            <ul className="divide-y divide-border">
              {diag.map((d) => (
                <li key={d.id} className="space-y-1 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2"><span>{d.office} · {d.label}</span><DiagnosticButton id={d.id} waiting={d.waiting} /></div>
                  {d.data ? <p className="break-words text-muted">{Object.entries(d.data).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </AdminSection>

      <AdminSection title="Diário do certificado">
        <Card className="p-4 text-sm">
          {diary.length === 0 ? <p className="text-muted">Nenhum uso de certificado registrado.</p> : (
            <ul className="max-h-80 divide-y divide-border overflow-y-auto">
              {diary.map((d) => <li key={d.id} className="flex flex-wrap justify-between gap-2 py-1"><span>{d.office} · certificado {d.certificate} · {d.purpose}</span><span className="text-muted">{formatDateTime(d.at)}</span></li>)}
            </ul>
          )}
        </Card>
      </AdminSection>
      <AdminSection title="Operação por escritório">
        <form method="get" className="mb-3 flex flex-wrap gap-2" role="search" aria-label="Buscar escritório no Box">
          <Input name="q" defaultValue={q} aria-label="Buscar" placeholder="Nome ou identificador" className="w-full sm:w-64" />
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>Buscar</button>
        </form>
        {overview.offices.length === 0 ? <Card className="p-10 text-center text-sm text-muted">Nenhum escritório cadastrado.</Card> : offices.length === 0 ? (
          <Card className="p-10 text-center text-sm text-muted"><p>Nenhum escritório encontrado.</p><Link href="/admin/box" className="mt-2 inline-block underline">Limpar busca</Link></Card>
        ) : (
          <section aria-label="Escritórios e conexões Box" className="space-y-3">
            {offices.map((office) => (
              <Card key={office.id}>
                <CardHeader
                  title={office.name}
                  description={`${office.slug} · ${office.syncs30d} ${plural(office.syncs30d, "sincronização", "sincronizações")} nos últimos 30 dias`}
                  action={office.suspended ? <Badge tone="danger">Escritório suspenso</Badge> : <Badge tone="success">Ativo</Badge>}
                />
                <CardBody className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Instâncias Box Lab <span className="text-muted">({office.runtimes.length})</span></h3>
                    {office.runtimes.length === 0 ? <p className="text-sm text-muted">Nenhuma instância enviou heartbeat ainda.</p> : (
                      <ul className="divide-y divide-border rounded-lg border border-border">
                        {office.runtimes.map((runtime, index) => {
                          const state = runtimeState(runtime);
                          return <li key={`${runtime.label}-${index}`} className="space-y-1 px-3 py-2 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{runtime.label}</span><Badge tone={state.tone}>{state.label}</Badge></div>
                            <p className="text-xs text-muted">Adaptadores: {runtime.adapters.join(", ") || "nenhum"} · envio automático {runtime.automaticTransfer ? "ligado" : "desligado"}</p>
                            <p className="text-xs text-muted">Último contato: {formatDateTime(runtime.lastHeartbeatAt)}{runtime.lastSyncAt ? ` · última sincronização: ${formatDateTime(runtime.lastSyncAt)}` : ""}</p>
                          </li>;
                        })}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Certificados cadastrados <span className="text-muted">({office.certificates.length})</span></h3>
                    {office.certificates.length === 0 ? <p className="text-sm text-muted">Nenhum certificado cadastrado.</p> : (
                      <ul className="divide-y divide-border rounded-lg border border-border">
                        {office.certificates.map((cert, index) => {
                          const state = certificateState[cert.status] ?? { label: "Estado desconhecido", tone: "neutral" as const };
                          return <li key={`${cert.label}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                            <div><p className="font-medium">{cert.label}</p><p className="text-xs text-muted">{cert.ownerName} · vence {formatDate(cert.notAfter)}{cert.ownerEmail ? ` · ${cert.ownerEmail}` : ""}</p></div>
                            <Badge tone={state.tone}>{state.label}</Badge>
                          </li>;
                        })}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h3 className="mb-2 text-sm font-medium">Atividade recente <span className="text-muted">(até 5)</span></h3>
                    {office.latestSyncs.length === 0 ? <p className="text-sm text-muted">Nenhuma sincronização Box registrada.</p> : (
                      <ul className="divide-y divide-border rounded-lg border border-border">
                        {office.latestSyncs.map((sync, index) => {
                          const state = syncState[sync.status] ?? { label: sync.status, tone: "neutral" as const };
                          return <li key={`${sync.retrievedAt.toISOString()}-${index}`} className="space-y-1 px-3 py-2 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{sync.source}</span><Badge tone={state.tone}>{state.label}</Badge></div>
                            <p className="text-xs text-muted">{sync.actorName}{sync.actorEmail ? ` · ${sync.actorEmail}` : ""} · {formatDateTime(sync.retrievedAt)}</p>
                            <p className="text-xs text-muted">Eventos: {coverageLabel(sync.eventsCoverage)} ({sync.counts.events}) · documentos: {coverageLabel(sync.documentsCoverage)} ({sync.counts.downloaded}/{sync.counts.documents} recebidos, {sync.counts.pending} pendentes, {sync.counts.failed} falhas)</p>
                          </li>;
                        })}
                      </ul>
                    )}
                  </div>
                </CardBody>
              </Card>
            ))}
          </section>
        )}
      </AdminSection>
    </div>
  );
}
