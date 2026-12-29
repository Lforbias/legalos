import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { Alert } from "@/components/ui/alert";
import { formatYmd } from "@/lib/dates/ymd";
import { isSubset } from "@/lib/permissions/check";
import { OWNER_ROLE_KEY } from "@/lib/permissions/roles";
import { TeamManager } from "@/modules/team/team-manager";
import { can } from "@/server/context";
import { openVacations } from "@/server/services/handoff.service";
import { listInvitations } from "@/server/services/invitation.service";
import { listMembers } from "@/server/services/membership.service";
import { listRoles } from "@/server/services/role.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Equipe" };

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ q?: string; convidar?: string }> }) {
  const { ctx, organization } = await requireTenant();
  if (!can(ctx, "members:read")) return <AccessDenied />;
  const sp = await searchParams;

  const [members, roles, invitations] = await Promise.all([
    listMembers(ctx),
    listRoles(ctx),
    can(ctx, "members:invite") ? listInvitations(ctx) : Promise.resolve([]),
  ]);
  const canHandoff = can(ctx, "members:manage") && can(ctx, "organization:manage");
  const vacations = canHandoff ? await openVacations(ctx) : [];
  const q = sp.q?.trim().toLowerCase();
  const filtered = q ? members.filter((m) => m.user.name.toLowerCase().includes(q) || m.user.email.toLowerCase().includes(q)) : members;

  return (
    <div className="space-y-4">
      {vacations.length ? (
        <Alert tone={vacations.some((v) => v.overdue) ? "warning" : "info"}>
          {vacations.map((v) => (
            <p key={v.id}>
              {v.name}: {v.overdue ? "a volta prevista era" : "de férias, volta em"} {formatYmd(v.returnOn)}.{" "}
              <Link href={`/configuracoes/equipe/passagem/${v.membershipId}`} className="underline">Ver carteira</Link>
            </p>
          ))}
        </Alert>
      ) : null}
      <TeamManager
      members={filtered.map((m) => ({
        id: m.id,
        status: m.status,
        employmentType: m.employmentType,
        createdAt: m.createdAt.toISOString(),
        user: m.user,
        role: m.role,
      }))}
      roles={roles.map((r) => ({
        id: r.id,
        key: r.key,
        name: r.name,
        // espelha a regra do servidor; a verificação real continua no servidor
        assignable: ctx.isOwner || (r.key !== OWNER_ROLE_KEY && isSubset(r.permissions, ctx.permissions)),
      }))}
      invitations={invitations.map((i) => ({
        id: i.id,
        email: i.email,
        createdAt: i.createdAt.toISOString(),
        expiresAt: i.expiresAt.toISOString(),
        expired: i.expired,
        roleName: i.role.name,
      }))}
      currentUserId={ctx.userId}
      canInvite={can(ctx, "members:invite")}
      canManage={can(ctx, "members:manage")}
      timezone={organization.timezone}
      canHandoff={canHandoff}
      openInvite={sp.convidar === "1" && can(ctx, "members:invite")}
    />
    </div>
  );
}
