"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { revokeLeakedKeyAction } from "./developer-actions";

export function KeyLeakForm() {
  const router = useRouter();
  const [text, setText] = React.useState("");
  const [result, setResult] = React.useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await safeAction(() => revokeLeakedKeyAction(text));
          if (r.ok && r.data) {
            setResult({ tone: "success", message: r.data.message });
            setText("");
            router.refresh();
          } else if (!r.ok) setResult({ tone: "error", message: r.message ?? "Não foi possível concluir." });
        });
      }}
    >
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <label htmlFor="leaked" className="sr-only">Chave exposta</label>
        <Input id="leaked" type="password" autoComplete="off" required value={text} onChange={(e) => setText(e.target.value)} placeholder="Cole a chave ou só o começo (lgos_1a2b3c4d)" className="min-w-0 flex-1" />
        <Button type="submit" variant="danger" loading={pending}>Desativar chave</Button>
      </div>
    </form>
  );
}
