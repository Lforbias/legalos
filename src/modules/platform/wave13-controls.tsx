"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { addDomainAction, removeDomainAction, verifyDomainAction } from "./wave13-actions";

export function Domains({ offices, rows }: { offices: { id: string; name: string }[]; rows: { organizationId: string; office: string; domain: string; token: string; verifiedAt: string | null }[] }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [org, setOrg] = React.useState("");
  const [domain, setDomain] = React.useState("");
  const run = (fn: () => Promise<ActionState>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else {
        after?.();
        router.refresh();
      }
    });
  };
  return (
    <div className="space-y-2 text-sm">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.organizationId} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{r.office} · {r.domain} {r.verifiedAt ? <span className="text-success">conferido</span> : <span className="text-muted">aguardando o DNS</span>}</span>
              <span className="flex gap-2">
                {r.verifiedAt ? null : <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => verifyDomainAction(r.organizationId))}>Conferir</Button>}
                <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => removeDomainAction(r.organizationId))}>Remover</Button>
              </span>
            </div>
            {r.verifiedAt ? null : <p className="break-all text-muted">Peça ao escritório para criar um registro TXT no domínio com o valor <code>{r.token}</code></p>}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Escritório do domínio" value={org} onChange={(e) => setOrg(e.target.value)} className="w-full sm:w-56">
          <option value="">Escolha o escritório</option>
          {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <Input aria-label="Domínio de e-mail" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="escritorio.adv.br" className="w-full sm:w-56" />
        <Button size="sm" loading={pending} disabled={!org || !domain} onClick={() => run(() => addDomainAction(org, domain), () => setDomain(""))}>Cadastrar</Button>
      </div>
    </div>
  );
}
