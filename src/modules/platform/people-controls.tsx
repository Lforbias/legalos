"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { safeAction } from "@/lib/safe-action";
import { changeOfficeOwnerAction, endDevicesAction, officeMembersAction, setErrorIssueAction, userDevicesAction } from "./people-actions";

type Result<T> = { ok: boolean; data?: T; message?: string };

function useRun() {
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = <T,>(fn: () => Promise<Result<T>>, after: (data: T | undefined) => void) => {
    setError(null);
    start(async () => {
      const r = (await safeAction(fn as never)) as Result<T>;
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else after(r.data);
    });
  };
  return { run, pending, error };
}

export function OwnerControl({ orgId }: { orgId: string }) {
  const router = useRouter();
  const { run, pending, error } = useRun();
  const [members, setMembers] = React.useState<{ userId: string; name: string; email: string; role: string; owner: boolean }[] | null>(null);
  const [choice, setChoice] = React.useState("");
  if (!members) return (
    <div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => officeMembersAction(orgId), (d) => setMembers(d ?? []))}>Trocar responsável…</Button>
    </div>
  );
  const owners = members.filter((m) => m.owner).map((m) => m.name).join(", ");
  const others = members.filter((m) => !m.owner);
  return (
    <div className="mt-2 space-y-2 rounded-md border border-border p-2 text-xs">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <p>Responsável hoje: <strong>{owners || "ninguém"}</strong></p>
      {others.length ? (
        <>
          <Select aria-label="Novo responsável" value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Escolha a pessoa</option>
            {others.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.role})</option>)}
          </Select>
          <p className="text-muted">Quem é responsável hoje passa a gerente do escritório.</p>
        </>
      ) : <p className="text-muted">Não há outra pessoa na equipe para assumir.</p>}
      <div className="flex gap-2">
        {others.length ? <Button size="sm" loading={pending} disabled={!choice} onClick={() => run(() => changeOfficeOwnerAction(orgId, choice), () => { setMembers(null); setChoice(""); router.refresh(); })}>Confirmar troca</Button> : null}
        <Button size="sm" variant="ghost" onClick={() => setMembers(null)}>Fechar</Button>
      </div>
    </div>
  );
}

type Device = { id: string; userAgent: string | null; ipAddress: string | null; lastSeenAt: Date; createdAt: Date };

/** Nome curto do aparelho a partir do navegador informado. */
function deviceName(ua: string | null) {
  if (!ua) return "Aparelho desconhecido";
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Mac OS/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Outro";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "navegador";
  return `${os} · ${browser}`;
}

export function DevicesControl({ userId, canEnd }: { userId: string; canEnd: boolean }) {
  const { run, pending, error } = useRun();
  const [devices, setDevices] = React.useState<Device[] | null>(null);
  const load = () => run(() => userDevicesAction(userId), (d) => setDevices(d ?? []));
  const end = (sessionId?: string) => run(() => endDevicesAction(userId, sessionId), load);
  if (!devices) return (
    <div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" variant="ghost" loading={pending} onClick={load}>Aparelhos…</Button>
    </div>
  );
  return (
    <div className="space-y-2 rounded-md border border-border p-2 text-xs">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {devices.length === 0 ? <p className="text-muted">Nenhum aparelho conectado.</p> : (
        <ul className="divide-y divide-border">
          {devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>{deviceName(d.userAgent)} <span className="text-muted">· {d.ipAddress ?? "sem IP"} · visto {formatDateTime(d.lastSeenAt)}</span></span>
              {canEnd ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => end(d.id)}>Desconectar</Button> : null}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {canEnd && devices.length > 1 ? <Button size="sm" variant="danger" loading={pending} onClick={() => end()}>Desconectar todos</Button> : null}
        <Button size="sm" variant="ghost" onClick={() => setDevices(null)}>Fechar</Button>
      </div>
    </div>
  );
}

export function ErrorIssueControl({ source, message, status, ownerName }: { source: string; message: string; status: string; ownerName: string }) {
  const router = useRouter();
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(status);
  const [owner, setOwner] = React.useState(ownerName);
  const save = (next: string, who: string) => run(() => setErrorIssueAction({ source, message, status: next, ownerName: who }), () => router.refresh());
  return (
    <div className="flex min-w-48 flex-col gap-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Select aria-label="Situação do erro" value={value} disabled={pending} onChange={(e) => { setValue(e.target.value); save(e.target.value, owner); }}>
        <option value="OPEN">Aberto</option>
        <option value="RESOLVED">Resolvido</option>
        <option value="IGNORED">Ignorado</option>
      </Select>
      <Input aria-label="Responsável pelo erro" placeholder="Responsável" maxLength={60} value={owner} onChange={(e) => setOwner(e.target.value)} onBlur={() => { if (owner !== ownerName) save(value, owner); }} />
    </div>
  );
}
