import Link from "next/link";
import { FlashHost } from "@/components/ui/flash";
import { redirect } from "next/navigation";
import { needsPilotTerms } from "@/server/services/pilot-terms.service";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { AppShell } from "@/components/layout/app-shell";
import { EVOLUTION_NAV } from "@/config/evolution-navigation";
import { NAV_ITEMS } from "@/config/navigation";
import { can } from "@/server/context";
import { prototypesEnabled } from "@/modules/prototypes/registry";
import { ResendVerificationButton } from "@/modules/auth/components";
import { LoginIntro } from "@/modules/auth/login-intro-overlay";
import { syncDueNotifications, unreadCount } from "@/server/services/notification.service";
import { listUserOrganizations } from "@/server/services/organization.service";
import { getEntitlements } from "@/server/services/plan.service";
import { requireTenant } from "@/server/session";
import { officeAdminNames } from "@/server/services/members";
import { unreadTotal } from "@/server/services/whatsapp.service";
import { coworkUnreadTotal } from "@/server/services/cowork-channel.service";

const PLAN_NOTICE: Partial<Record<string, (days: number | null) => string>> = {
  trial_ending: (d) => `Seu período de teste termina ${d === 0 ? "hoje" : d === 1 ? "amanhã" : `em ${d} dias`}. Fale com a administração para contratar um plano.`,
  trial_expired: () => "O período de teste terminou: você continua consultando e baixando tudo, mas novos envios, IA e convites estão pausados até contratar um plano.",
  canceled: () => "A assinatura está cancelada: consulta e download continuam; novos envios, IA e convites estão pausados.",
  past_due: () => "Há um pagamento em atraso. Regularize com a administração para evitar a pausa de novos envios.",
};

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { session, ctx } = await requireTenant();
  // cliente externo só usa o portal; o painel interno não é para ele
  if (ctx.roleKey === "CLIENT") redirect("/portal");
  // MVP: termos do piloto com aceite registrado (LEGALOS_PILOT_TERMS=1)
  if (await needsPilotTerms(ctx.userId)) redirect("/termos-do-piloto");
  // consultas independentes em paralelo (antes eram 6 em sequência a cada navegação)
  const [organizations, unread, chatBadge, coworkBadge, ent] = await Promise.all([
    listUserOrganizations(session.user.id),
    // avisos de vencimento são gerados sob demanda (no máximo 1x/min por usuário); falha aqui nunca derruba a página
    syncDueNotifications(ctx).catch(() => 0).then(() => unreadCount(ctx)),
    can(ctx, "whatsapp:read") ? unreadTotal(ctx).catch(() => 0) : Promise.resolve(0),
    can(ctx, "cowork:read") ? coworkUnreadTotal(ctx).catch(() => 0) : Promise.resolve(0),
    getEntitlements(ctx.organizationId).catch(() => null),
  ]);
  const planNotice = ent ? PLAN_NOTICE[ent.state]?.(ent.trialDaysLeft) ?? null : null;
  const visibleKeys = NAV_ITEMS.filter((n) => {
    const permitted = n.permissionAny ? n.permissionAny.some((permission) => can(ctx, permission)) : !n.permission || can(ctx, n.permission);
    return (n.key !== "prototypes" || prototypesEnabled()) && permitted;
  }).map((n) => n.key);

  const evolutionKeys = EVOLUTION_NAV.filter((item) =>
    !(item.key === "evo-admin-horas" && can(ctx, "productivity:read")) &&
    (!(item.key === "evo-juridico-acervo" || item.key === "evo-juridico-entrada-legalmail") || legalMailArchivePreviewEnabled()) &&
    (item.permissionAny ? item.permissionAny.some((permission) => can(ctx, permission)) : !item.permission || can(ctx, item.permission)),
  ).map((item) => item.key);

  return (
    <AppShell
      user={{ name: session.user.name, email: session.user.email }}
      organizations={organizations.map((o) => ({ id: o.id, name: o.name, roleName: o.roleName }))}
      activeOrganizationId={ctx.organizationId}
      visibleKeys={visibleKeys}
      chatBadge={chatBadge}
      coworkBadge={coworkBadge}
      evolutionKeys={evolutionKeys}
      officeAdmins={await officeAdminNames(ctx).catch(() => [])}
      create={{
        canCreateTask: can(ctx, "tasks:write"),
        canCreateDeadline: can(ctx, "deadlines:write") && can(ctx, "cases:read"),
        canCreateClient: can(ctx, "clients:write"),
        canCreateCase: can(ctx, "cases:write"),
        canCreateEntry: can(ctx, "finance:write"),
        canCreateDocument: can(ctx, "documents:write"),
        canCreateLead: can(ctx, "crm:write"),
      }}
      canSeeActivity={(["tasks:read", "deadlines:read", "cases:read", "documents:read"] as const).some((p) => can(ctx, p))}
      notifications={{ unread }}
      banner={
        planNotice ? (
          <div className="flex flex-wrap items-center justify-center gap-2 border-b border-warning/30 bg-warning-bg px-4 py-1.5 text-xs text-warning" data-testid="plan-banner">
            {planNotice} <Link href="/configuracoes/plano" className="underline">Ver plano e uso</Link>
          </div>
        ) : session.user.emailVerifiedAt ? null : (
          <div className="flex flex-wrap items-center justify-center gap-2 border-b border-warning/30 bg-warning-bg px-4 py-1.5 text-xs text-warning">
            Seu e-mail ainda não foi confirmado. <ResendVerificationButton />
          </div>
        )
      }
    >
      <LoginIntro name={session.user.name} />
      <FlashHost />
      {children}
    </AppShell>
  );
}
