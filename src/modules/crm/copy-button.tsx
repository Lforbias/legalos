"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";

export function CopyProposalButton({ text }: { text: string }) {
  const [state, setState] = React.useState<"idle" | "ok" | "fail">("idle");
  return (
    <Button
      variant="secondary"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => setState("ok"), () => setState("fail"));
      }}
    >
      {state === "ok" ? "Copiado" : state === "fail" ? "Não foi possível copiar" : "Copiar"}
    </Button>
  );
}
