import { RoleSelect } from "@/modules/platform/wave12-controls";
import { listTeam } from "@/server/services/platform-wave12.service";
import { Card as TeamCard } from "@/components/ui/card";
import { ConfirmIdentity } from "@/modules/platform/wave10-controls";
import { CONFIRM_MINUTES, confirmedUntil } from "@/server/services/platform-wave10.service";
import { OabList } from "@/modules/platform/wave8-controls";
import { blockedRobots, oabToCheck } from "@/server/services/platform-wave8.service";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { UserControls } from "@/modules/platform/admin-controls";
import { BlockList } from "@/modules/platform/tools-controls";
import { listBlockedEmails } from "@/server/services/platform-tools.service";
import { DevicesControl } from "@/modules/platform/people-controls";
import { AdminSection, Kpi } from "@/modules/platform/admin-ui";
import { requirePlatform } from "@/server/platform";
import { listPlatformUsers } from "@/server/services/platform.service";

export const metadata: Metadata = { title: "Administração — usuários" };
export const dynamic = "force-dynamic";

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { pc } = await requirePlatform();
  const team = await listTeam(pc);
  const confirmed = await confirmedUntil(pc);
  const sp = await searchParams;
  const [r, blocked] = await Promise.all([listPlatformUsers(pc, { q: sp.q }), listBlockedEmails(pc)]);
  const [robots, oab] = await Promise.all([blockedRobots(pc), oabToCheck(pc)]);
  return (
    <div>
      <ConfirmIdentity until={confirmed} minutes={CONFIRM_MINUTES} />
      <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">Sua equipe no painel ({team.rows.length})</summary>
        <TeamCard className="mt-2 p-3">
          <p className="text-muted">Suporte cuida de contas, Financeiro de dinheiro, Só leitura não muda nada. Só quem é Dono troca papéis.</p>
          <ul className="divide-y divide-border">{team.rows.map((m) => <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>{m.name} <span className="break-all text-muted">{m.email}</span></span><RoleSelect userId={m.userId} role={m.role} canChange={team.me === "dono"} /></li>)}</ul>
        </TeamCard>
      </details>
      <PageHeader title="Usuários" description="Desativar encerra todas as sessões do usuário em todos os escritórios. Super-administradores só são alterados pelo script de administração." />
      <form method="get" className="mb-4 flex flex-wrap gap-2" role="search" aria-label="Buscar usuários">
        <label htmlFor="q" className="sr-only">Buscar</label>
        <Input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Nome ou e-mail" className="w-full sm:w-72" />
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>Buscar</button>
      </form>
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Usuários encontrados" value={r.total} />
        <Kpi label="Sem 2FA" value={r.items.filter((u) => !u.mfa).length} hint="Na lista abaixo" />
        <Kpi label="Desativados" value={r.items.filter((u) => u.disabledAt).length} hint="Na lista abaixo" />
        <Kpi label="Bloqueados" value={r.items.filter((u) => u.locked).length} hint="Na lista abaixo" />
      </div>
      <AdminSection title={`OAB a conferir (${oab.length})`}>
        <Card><OabList items={oab} /></Card>
      </AdminSection>
      <p className="mb-3 text-sm text-muted">Robôs barrados no cadastro nos últimos 30 dias: <strong className="tabular-nums">{robots}</strong></p>
      <AdminSection title="Bloqueio de cadastro">
        <Card><BlockList items={blocked} /></Card>
      </AdminSection>
      <AdminSection title="Lista de usuários">
        {r.total > r.items.length ? <p className="mb-2 text-xs text-warning">Mostrando {r.items.length} de {r.total}.</p> : null}
        {r.items.length === 0 ? (
          <Card className="p-10 text-center text-sm text-muted">
            <p>Nenhum usuário encontrado.</p>
            {sp.q ? <Link href="/admin/usuarios" className="mt-2 inline-block underline">Limpar busca</Link> : null}
          </Card>
        ) : (
          <Card>
            <ul aria-label="Usuários" className="divide-y divide-border">
              {r.items.map((u) => (
                <li key={u.id} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[2fr_2fr_1.5fr_1fr_auto] md:gap-4">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{u.name}</p>
                    <p className="break-all text-xs text-muted">{u.email}</p>
                  </div>
                  <div className="min-w-0 break-words text-xs">
                    {u.organizations.length === 0 ? <p className="text-muted">Sem escritório</p> : u.organizations.map((o) => (
                      <p key={o.id}>{o.name} <span className="text-muted">({o.role})</span>{o.suspended ? <Badge tone="danger" className="ml-1">suspenso</Badge> : null}</p>
                    ))}
                  </div>
                  <div className="flex flex-wrap content-start items-start gap-1">
                    {u.mfa ? <Badge tone="success">2FA</Badge> : <Badge tone="warning">Sem 2FA</Badge>}
                    {u.disabledAt ? <Badge tone="danger">Desativado</Badge> : null}
                    {u.locked ? <Badge tone="warning">Bloqueado</Badge> : null}
                    {u.isPlatformAdmin ? <Badge tone="info">Super-admin</Badge> : null}
                  </div>
                  <p className="text-xs text-muted">Último login: {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Nunca"}</p>
                  <div className="md:justify-self-end"><UserControls userId={u.id} disabled={Boolean(u.disabledAt)} locked={u.locked} protectedUser={u.isPlatformAdmin || u.id === pc.userId} /></div>
                  <div className="md:col-span-5"><DevicesControl userId={u.id} canEnd={!u.isPlatformAdmin} /></div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </AdminSection>
    </div>
  );
}
