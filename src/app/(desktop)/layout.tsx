import Link from "next/link";
import { redirect } from "next/navigation";
import { requireTenant } from "@/server/session";
import { can } from "@/server/context";
import { AccessDenied } from "@/components/layout/access-denied";
import { BackToAppLink } from "@/components/layout/back-to-app-link";
import { NavigationMemory } from "@/components/layout/navigation-memory";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { FeedbackButton } from "@/modules/feedback/feedback-button";

/** Independent authenticated workspace: no Func shell, sidebar or floating widget (o "Reportar problema" fica no cabeçalho). */
export default async function DesktopLayout({ children }: { children: React.ReactNode }) {
  const { ctx, organization, session } = await requireTenant();
  if (ctx.roleKey === "CLIENT") redirect("/portal");
  if (!can(ctx, "clients:read")) return <AccessDenied />;
  return <div className="desktop-shell min-h-dvh bg-bg text-fg">
    <header className="mx-auto flex min-h-24 max-w-[1680px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 md:px-14">
      <Link href="/area-de-trabalho" className="inline-flex items-center" aria-label="Início das Pastas dos clientes"><span className="text-lg font-semibold tracking-tight">Pastas dos clientes</span></Link>
      <span className="hidden max-w-md truncate text-xs text-muted md:block">{organization.name}</span>
      <div className="flex flex-wrap items-center gap-3 md:gap-6"><FeedbackButton variant="inline" organizationName={organization.name} userName={session.user.name} /><ThemeToggle /><BackToAppLink /></div>
    </header>
    <NavigationMemory />
    <main id="conteudo" className="mx-auto max-w-[1520px] px-4 pb-12 md:px-14">{children}</main>
  </div>;
}
