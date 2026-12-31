"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { PasswordInput } from "@/components/ui/password-input";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import {
  acceptInviteAction,
  forgotPasswordAction,
  loginAction,
  verifyMfaAction,
  type LoginResult,
  registerAction,
  resendVerificationAction,
  resetPasswordAction,
  verifyEmailAction,
} from "./actions";
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  type ForgotPasswordInput,
  type LoginInput,
  type RegisterInput,
  type ResetPasswordInput,
} from "./schemas";
import { markLoginIntro } from "./login-intro";

function useGo() {
  const router = useRouter();
  return (to: string) => {
    router.replace(to);
    router.refresh();
  };
}

export function LoginForm({ next, inviteToken }: { next?: string; inviteToken?: string }) {
  const navigate = useGo();
  // marca a animação de entrada só para quem acabou de entrar (vale também após o código de 2 etapas)
  const go = (to: string) => {
    markLoginIntro();
    navigate(to);
  };
  const [challenge, setChallenge] = React.useState<string | null>(null);
  const { form, submit, pending, message } = useServerForm<LoginInput, LoginResult>({
    guard: false,
    schema: loginSchema,
    defaultValues: { email: "", password: "", next, inviteToken },
    action: loginAction,
    onSuccess: (data) => (data?.mfaChallenge ? setChallenge(data.mfaChallenge) : go(data?.redirectTo ?? "/escritorio")),
  });
  if (challenge) return <MfaStep challenge={challenge} onDone={go} onCancel={() => setChallenge(null)} />;
  // cliente vindo da vitrine (next=/portal): sem "Criar conta", que abre um escritório novo
  const portal = !inviteToken && (next === "/portal" || !!next?.startsWith("/portal/"));
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-[34px] font-medium leading-tight tracking-[-0.045em]">
        {portal ? <>Acesso do <em className="title-accent">cliente</em></> : <>Bom te ver <em className="title-accent">de novo.</em></>}
      </h1>
      <p className="!mt-2 pb-3 text-sm text-muted">{portal ? "Entre para acompanhar seus processos e documentos. O acesso começa pelo convite enviado pelo seu escritório." : "Entre com sua conta do escritório."}</p>
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="E-mail" htmlFor="email" error={fieldError(form, "email")}>
        <Input id="email" type="email" autoComplete="email" aria-invalid={!!form.formState.errors.email} {...form.register("email")} />
      </Field>
      <Field label="Senha" htmlFor="password" error={fieldError(form, "password")}>
        <PasswordInput id="password" autoComplete="current-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />
      </Field>
      <Button type="submit" className="w-full" loading={pending}>
        Entrar
      </Button>
      <div className="flex flex-col items-center text-sm text-muted">
        <Link href="/forgot-password" className="inline-flex min-h-10 items-center hover:text-fg hover:underline">
          Esqueci minha senha
        </Link>
        {portal ? null : (
          <Link href={inviteToken ? `/register?invite=${encodeURIComponent(inviteToken)}` : "/register"} className="inline-flex min-h-10 items-center text-primary-text hover:underline">
            Criar conta
          </Link>
        )}
      </div>
    </form>
  );
}

function MfaStep({ challenge, onDone, onCancel }: { challenge: string; onDone: (to: string) => void; onCancel: () => void }) {
  const [code, setCode] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await verifyMfaAction({ challenge, code });
          if (r.ok) onDone(r.data?.redirectTo ?? "/escritorio");
          else {
            setError(r.message ?? "Não foi possível verificar o código.");
            setCode("");
          }
        });
      }}
    >
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Verificação em duas etapas</h1>
      <p className="text-sm text-muted">Digite o código de 6 dígitos do seu aplicativo autenticador ou um código de recuperação.</p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field label="Código" htmlFor="mfa-code">
        <Input id="mfa-code" inputMode="text" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Button type="submit" className="w-full" loading={pending}>
        Verificar
      </Button>
      <button type="button" className="text-xs text-primary-text hover:underline" onClick={onCancel}>
        Voltar
      </button>
    </form>
  );
}

export function RegisterForm({ inviteToken, inviteEmail, needsCode = false }: { inviteToken?: string; inviteEmail?: string; needsCode?: boolean }) {
  const go = useGo();
  const { form, submit, pending, message } = useServerForm<RegisterInput, { redirectTo: string }>({
    guard: false,
    schema: registerSchema,
    defaultValues: { name: "", email: inviteEmail ?? "", password: "", inviteToken, accessCode: "" },
    action: registerAction,
    onSuccess: (data) => go(data?.redirectTo ?? "/onboarding"),
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Criar conta</h1>
      {inviteToken ? null : <p className="!mt-2 text-sm text-muted">14 dias grátis, sem cartão. Depois você configura o escritório.</p>}
      {needsCode ? (
        <Alert tone="info">
          O cadastro é feito com um código de acesso. Ainda não tem?{" "}
          <Link href="/produto#interesse" className="font-medium underline">Peça pela lista de interesse</Link>.
        </Alert>
      ) : null}
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Nome completo" htmlFor="name" error={fieldError(form, "name")}>
        <Input id="name" autoComplete="name" aria-invalid={!!form.formState.errors.name} {...form.register("name")} />
      </Field>
      <Field label="E-mail" htmlFor="email" error={fieldError(form, "email")}>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          readOnly={!!inviteEmail}
          aria-invalid={!!form.formState.errors.email}
          {...form.register("email")}
        />
      </Field>
      <Field label="Senha" htmlFor="password" error={fieldError(form, "password")} hint="Mínimo de 10 caracteres, com letras e números.">
        <PasswordInput id="password" autoComplete="new-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />
      </Field>
      {needsCode ? (
        <Field label="Código de acesso" htmlFor="accessCode" error={fieldError(form, "accessCode")} hint="Fornecido pela administração do LegalOS.">
          <Input id="accessCode" autoComplete="off" aria-invalid={!!form.formState.errors.accessCode} {...form.register("accessCode")} />
        </Field>
      ) : null}
      <input type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="absolute -left-[9999px] h-px w-px opacity-0" {...form.register("website")} />
      <Button type="submit" className="w-full" loading={pending}>
        Criar conta
      </Button>
      <p className="text-center text-xs text-muted">
        Já tem conta?{" "}
        <Link href={inviteToken ? `/login?invite=${encodeURIComponent(inviteToken)}` : "/login"} className="text-primary-text hover:underline">
          Entrar
        </Link>
      </p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [sent, setSent] = React.useState(false);
  const { form, submit, pending, message } = useServerForm<ForgotPasswordInput, undefined>({
    guard: false,
    schema: forgotPasswordSchema,
    defaultValues: { email: "" },
    action: forgotPasswordAction,
    onSuccess: () => setSent(true),
  });
  if (sent) {
    return (
      <div className="space-y-4">
        <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Verifique seu e-mail</h1>
        <Alert tone="info">
          Se existir uma conta com este e-mail, enviaremos um link de redefinição válido por 1 hora.
          <br />
          <span className="text-xs opacity-80">
            Observação: o envio de e-mail ainda não está configurado nesta instalação; em ambiente de desenvolvimento o link é registrado no log do servidor.
          </span>
        </Alert>
        <Link href="/login" className="text-xs text-primary-text hover:underline">
          Voltar ao login
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Recuperar senha</h1>
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="E-mail" htmlFor="email" error={fieldError(form, "email")}>
        <Input id="email" type="email" autoComplete="email" aria-invalid={!!form.formState.errors.email} {...form.register("email")} />
      </Field>
      <Button type="submit" className="w-full" loading={pending}>
        Enviar link
      </Button>
      <Link href="/login" className="block text-center text-xs text-primary-text hover:underline">
        Voltar ao login
      </Link>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [done, setDone] = React.useState(false);
  const { form, submit, pending, message } = useServerForm<ResetPasswordInput, undefined>({
    guard: false,
    schema: resetPasswordSchema,
    defaultValues: { token, password: "" },
    action: resetPasswordAction,
    onSuccess: () => setDone(true),
  });
  if (done) {
    return (
      <div className="space-y-4">
        <Alert tone="success">Senha redefinida. Todas as sessões anteriores foram encerradas.</Alert>
        <Link href="/login" className="text-sm text-primary-text hover:underline">
          Ir para o login
        </Link>
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Nova senha</h1>
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Nova senha" htmlFor="password" error={fieldError(form, "password")} hint="Mínimo de 10 caracteres, com letras e números.">
        <PasswordInput id="password" autoComplete="new-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />
      </Field>
      <Button type="submit" className="w-full" loading={pending}>
        Redefinir senha
      </Button>
    </form>
  );
}

export function VerifyEmailPanel({ token }: { token: string }) {
  const [state, setState] = React.useState<"idle" | "ok" | "error">("idle");
  const [msg, setMsg] = React.useState("");
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Confirmar e-mail</h1>
      {state === "ok" ? <Alert tone="success">E-mail confirmado com sucesso.</Alert> : null}
      {state === "error" ? (
        <>
          <Alert tone="error">{msg}</Alert>
          <ResendHelp />
        </>
      ) : null}
      {state === "idle" ? (
        <Button
          className="w-full"
          loading={pending}
          onClick={() =>
            start(async () => {
              const res = await verifyEmailAction({ token });
              if (res.ok) setState("ok");
              else {
                setState("error");
                setMsg(res.message ?? "Link inválido.");
              }
            })
          }
        >
          Confirmar meu e-mail
        </Button>
      ) : null}
      <Link href="/dashboard" className="block text-center text-xs text-primary-text hover:underline">
        Ir para o sistema
      </Link>
    </div>
  );
}

/** Saída para link de confirmação que não vale mais: o reenvio fica no aviso do topo, já com a conta aberta. */
function ResendHelp() {
  return (
    <>
      <p className="text-sm text-muted">O link pode ter vencido, já ter sido usado ou ter chegado cortado no e-mail. Entre na sua conta e use “Reenviar confirmação”, no aviso do topo da tela.</p>
      <Link href="/login" className={buttonVariants({ className: "w-full" })}>Entrar e reenviar o e-mail</Link>
    </>
  );
}

export function VerifyEmailInvalid() {
  return (
    <div className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Confirmar e-mail</h1>
      <Alert tone="error">Link de verificação inválido.</Alert>
      <ResendHelp />
    </div>
  );
}

export function ResendVerificationButton() {
  const [done, setDone] = React.useState(false);
  const [pending, start] = React.useTransition();
  if (done) return <span className="text-xs">Solicitação registrada.</span>;
  return (
    <button
      type="button"
      disabled={pending}
      className="cursor-pointer text-xs underline underline-offset-2"
      onClick={() =>
        start(async () => {
          const res = await resendVerificationAction();
          if (res.ok) setDone(true);
        })
      }
    >
      Reenviar confirmação
    </button>
  );
}

export function AcceptInvitePanel({ token, organizationName, roleName }: { token: string; organizationName: string; roleName: string }) {
  const go = useGo();
  const [msg, setMsg] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-4">
      <h1 className="text-[28px] font-medium leading-tight tracking-[-0.04em]">Aceitar convite</h1>
      <p className="text-sm text-muted">
        Você foi convidado(a) para <strong className="text-fg">{organizationName}</strong> como <strong className="text-fg">{roleName}</strong>.
      </p>
      {msg ? <Alert tone="error">{msg}</Alert> : null}
      <Button
        className="w-full"
        loading={pending}
        onClick={() =>
          start(async () => {
            const res = await acceptInviteAction({ token });
            if (res.ok) go(res.data?.redirectTo ?? "/dashboard");
            else setMsg(res.message ?? "Não foi possível aceitar o convite.");
          })
        }
      >
        Entrar no escritório
      </Button>
    </div>
  );
}
