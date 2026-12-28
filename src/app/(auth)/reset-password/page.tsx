import type { Metadata } from "next";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { ResetPasswordForm } from "@/modules/auth/components";
import { buttonVariants } from "@/components/ui/button";
import { isResetTokenValid } from "@/server/services/auth.service";

export const metadata: Metadata = { title: "Redefinir senha" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  if (!token) {
    return (
      <div className="space-y-3">
        <Alert tone="error">Link inválido. Solicite uma nova redefinição.</Alert>
        <Link href="/forgot-password" className="text-sm text-primary-text hover:underline">
          Solicitar novo link
        </Link>
      </div>
    );
  }
  if (!(await isResetTokenValid(token))) {
    return (
      <div className="space-y-4">
        <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Este link venceu</h1>
        <p className="text-sm text-muted">O link para criar uma nova senha vale por 1 hora e só pode ser usado uma vez.</p>
        <Link href="/forgot-password" className={buttonVariants({ className: "w-full" })}>
          Enviar novo link
        </Link>
      </div>
    );
  }
  return <ResetPasswordForm token={token} />;
}
