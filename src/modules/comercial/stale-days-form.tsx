"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { saveStaleDaysAction } from "./actions";

export function StaleDaysForm({ days }: { days: number }) {
  const router = useRouter();
  const [value, setValue] = React.useState(String(days));
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const r = await safeAction(() => saveStaleDaysAction(Number(value)));
          if (!r.ok) setError(r.message ?? "Não foi possível salvar.");
          if (!r.offline) router.refresh();
        });
      }}
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="stale-days">Considerar parado depois de</label>
        <Input id="stale-days" type="number" min={1} max={365} required value={value} onChange={(e) => setValue(e.target.value)} className="!w-24" />
        <span>dias sem contato</span>
        <Button type="submit" size="sm" variant="secondary" loading={pending}>Salvar</Button>
      </div>
    </form>
  );
}
