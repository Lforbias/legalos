"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { linkCaseAction } from "./actions";

export function LinkProcessButton({ conversationId, caseId }: { conversationId: string; caseId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="border-b border-border p-2">
      {error ? <Alert tone="error" className="mb-2">{error}</Alert> : null}
      <Button size="sm" variant="secondary" loading={pending} onClick={() => start(async () => {
        setError(null);
        const result = await linkCaseAction(conversationId, caseId);
        if (!result.ok) setError(result.message ?? "Não foi possível vincular o processo.");
        else router.refresh();
      })}>
        Vincular este processo à conversa
      </Button>
    </div>
  );
}
