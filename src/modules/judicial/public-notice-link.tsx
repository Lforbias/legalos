"use client";

import { CaseSearchField } from "@/modules/cases/case-search-field";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { linkPublicDjenNoticeAction, processPublicDjenNoticeAction } from "./public-notice-link-actions";

export function PublicNoticeLink({ noticeId, processEnabled = false, linkEnabled = true }: { noticeId: string; cases?: { id: string; title: string; number: string | null }[]; processEnabled?: boolean; linkEnabled?: boolean }) {
  const router = useRouter();
  const [caseId, setCaseId] = React.useState("");
  const [message, setMessage] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {linkEnabled ? <>
      <label className="sr-only" htmlFor={`public-notice-case-${noticeId}`}>Vincular publicação a processo</label>
      <div className="min-w-56"><CaseSearchField id={`public-notice-case-${noticeId}`} value={caseId} onChange={setCaseId} /></div>
      <Button size="sm" variant="secondary" disabled={!caseId || pending} loading={pending} onClick={() => start(async () => {
        const result = await linkPublicDjenNoticeAction(noticeId, caseId);
        if (!result.ok) setMessage({ tone: "error", text: result.message ?? "Não foi possível vincular a publicação." });
        else {
          setMessage({ tone: "success", text: "Publicação vinculada ao processo." });
          setCaseId("");
          router.refresh();
        }
      })}>Vincular</Button>
      </> : null}
      {message ? <Alert tone={message.tone} className="basis-full">{message.text}</Alert> : null}
      {processEnabled ? <Button size="sm" variant="ghost" disabled={pending} loading={pending} onClick={() => start(async () => { const result = await processPublicDjenNoticeAction(noticeId); if (!result.ok) setMessage({ tone: "error", text: result.message ?? "Não foi possível concluir." }); else { setMessage({ tone: "success", text: "Publicação marcada como tratada." }); router.refresh(); } })}>Marcar como tratada</Button> : null}
    </div>
  );
}
