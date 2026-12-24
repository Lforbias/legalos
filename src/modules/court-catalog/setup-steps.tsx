import Link from "next/link";
import { CheckCircle2, Lock } from "lucide-react";

export type SetupInput = {
  djenMonitors: number;
  mfa: boolean;
  certificate: boolean;
  /** Ligação direta com os tribunais liberada para o escritório. */
  enabled: boolean;
  /** Tribunais com busca automática, onde há processos e nenhum acesso ligado. */
  toConnect: string[];
  connected: boolean;
  fetched: boolean;
};

export type SetupStep = { title: string; text: string; href: string; cta: string; done: boolean; blocked: boolean };

const BASE = "/escritorio/juridico/fontes";

export function setupSteps(i: SetupInput): SetupStep[] {
  const step = (title: string, text: string, cta: string, href: string, done: boolean, direct = false): SetupStep => ({ title, text, cta, href, done, blocked: direct && !i.enabled });
  return [
    step("Acompanhar o Diário", "Informe a OAB de cada advogado. Cobre todos os tribunais e não pede senha.", "Cadastrar OAB", "/integracoes", i.djenMonitors > 0),
    step("Proteger sua conta", "Antes de guardar o certificado, ative a verificação em duas etapas.", "Ativar", "/conta", i.mfa),
    step("Enviar o certificado A1", "Arquivo .pfx ou .p12 e a senha dele. Token ou cartão (A3) não funciona.", "Enviar certificado", `${BASE}?aba=acessos`, i.certificate, true),
    step("Ligar os tribunais", i.toConnect.length ? `Você tem processos em ${i.toConnect.join(", ")}.` : "Ligue os tribunais onde você tem processos.", "Ligar tribunais", `${BASE}?aba=tribunais`, i.connected && !i.toConnect.length, true),
    step("Buscar os processos", "Traz andamentos e documentos.", "Ir para os tribunais", `${BASE}?aba=tribunais`, i.fetched, true),
  ];
}

export function SetupSteps({ steps }: { steps: SetupStep[] }) {
  const pending = steps.filter((s) => !s.done && !s.blocked).length;
  const blocked = steps.some((s) => s.blocked);
  return (
    <details open={pending > 0} className="rounded-xl border border-border" data-testid="setup-steps">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">Passo a passo <span className="font-normal text-muted">({steps.filter((s) => s.done).length} de {steps.length} feitos)</span></summary>
      {blocked ? <p className="border-t border-border px-4 py-3 text-xs text-muted">A ligação direta com os tribunais ainda não está liberada para o seu escritório. O Diário (passo 1) já funciona.</p> : null}
      <ol className="divide-y divide-border border-t border-border">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-wrap items-center gap-3 px-4 py-3">
            {s.done ? <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="Feito" />
              : s.blocked ? <Lock className="h-5 w-5 shrink-0 text-muted" aria-label="Bloqueado" />
                : <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-[11px]">{i + 1}</span>}
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-sm font-medium">{s.title}</p>
              <p className="text-xs text-muted">{s.text}</p>
            </div>
            {!s.done && !s.blocked ? <Link href={s.href} className="inline-flex h-9 items-center rounded-lg border border-border bg-surface-2 px-3.5 text-sm font-medium hover:bg-surface-3">{s.cta}</Link> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}
