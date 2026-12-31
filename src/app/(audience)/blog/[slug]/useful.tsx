"use client";

import * as React from "react";
import { votePostAction } from "./vote-action";

export function WasItUseful({ slug }: { slug: string }) {
  const [state, setState] = React.useState<"ask" | "sending" | "done" | "error">("ask");
  async function vote(useful: boolean) {
    setState("sending");
    setState((await votePostAction(slug, useful).catch(() => ({ ok: false }))).ok ? "done" : "error");
  }
  return (
    <div className="aud-card">
      {state === "done" ? <p role="status">Obrigado pela resposta.</p> : (
        <>
          <h3>Este texto foi útil?</h3>
          {state === "error" ? <p role="alert" className="aud-muted">Não foi possível registrar agora.</p> : null}
          <p>
            <button type="button" className="aud-btn primary" disabled={state === "sending"} onClick={() => void vote(true)}>Sim</button>{" "}
            <button type="button" className="aud-btn" disabled={state === "sending"} onClick={() => void vote(false)}>Não</button>
          </p>
        </>
      )}
    </div>
  );
}
