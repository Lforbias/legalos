import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/lib/db/client";
import { getTenant } from "@/server/session";

/** Nome de quem libera o acesso: o dono do escritório da sessão. */
async function ownerName(): Promise<string | null> {
  const tenant = await getTenant();
  if (!tenant) return null;
  const owner = await db.membership.findFirst({
    where: { organizationId: tenant.ctx.organizationId, status: "ACTIVE", role: { key: "OWNER" }, user: { disabledAt: null } },
    orderBy: { createdAt: "asc" },
    select: { user: { select: { name: true } } },
  });
  return owner?.user.name ?? null;
}

export async function AccessDenied({ detail }: { detail?: string }) {
  const who = await ownerName();
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-border bg-surface p-8 text-center">
      <ShieldAlert className="mx-auto h-8 w-8 text-warning" aria-hidden />
      <h1 className="mt-3 text-base font-semibold">Você não tem acesso a esta área</h1>
      <p className="mt-1 text-sm text-muted">{detail ?? "Seu perfil não permite ver esta página."}</p>
      <p className="mt-1 text-sm text-muted">{who ? `Quem libera o acesso: ${who}.` : "Fale com o administrador do escritório."}</p>
      <Link href="/escritorio" className={`${buttonVariants({})} mt-4`}>Voltar ao início</Link>
    </div>
  );
}
