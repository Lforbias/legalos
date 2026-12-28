"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { returnCareAction, transferCareAction } from "./actions";
import { plural } from "@/lib/format/plural";

type Item = { id: string; title: string; detail: string; confidential: boolean };
type Group = { type: "case" | "deadline" | "task" | "event" | "notice"; label: string; items: Item[] };

export function HandoffForm({
  membershipId,
  minReturn,
  substitutes,
  groups,
  history,
}: {
  membershipId: string;
  minReturn: string;
  substitutes: { id: string; name: string }[];
  groups: Group[];
  history: { id: string; text: string; status: string | null; canReturn: boolean }[];
}) {
  const router = useRouter();
  const [kind, setKind] = React.useState<"DEPARTURE" | "VACATION">("DEPARTURE");
  const [returnOn, setReturnOn] = React.useState("");
  const [grant, setGrant] = React.useState(false);
  const [to, setTo] = React.useState<Record<string, string>>({});
  const [feedback, setFeedback] = React.useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [pending, start] = React.useTransition();

  const all = groups.flatMap((g) => g.items.map((i) => ({ type: g.type, ...i })));
  const chosen = all.filter((i) => to[`${i.type}:${i.id}`]).map((i) => ({ type: i.type, id: i.id, toUserId: to[`${i.type}:${i.id}`]! }));
  const hasConfidential = all.some((i) => i.confidential && to[`${i.type}:${i.id}`]);
  const options = substitutes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>);

  const submit = () =>
    start(async () => {
      const res = await transferCareAction({ membershipId, kind, returnOn: kind === "VACATION" ? returnOn || null : null, grantConfidential: grant, items: chosen });
      if (!res.ok) return setFeedback({ tone: "error", text: res.message ?? "Falha na operação." });
      setFeedback({ tone: "success", text: `${res.data!.moved} ${plural(res.data!.moved, "item repassado", "itens repassados")}. Restam ${res.data!.remaining} com a pessoa.` });
      setTo({});
      router.refresh();
    });

  const giveBack = (id: string) =>
    start(async () => {
      const res = await returnCareAction(id);
      if (!res.ok) return setFeedback({ tone: "error", text: res.message ?? "Falha na operação." });
      setFeedback({ tone: "success", text: `${res.data!.returned} ${plural(res.data!.returned, "item devolvido", "itens devolvidos")}. ${res.data!.kept} ficaram como estão (concluídos ou já repassados).` });
      router.refresh();
    });

  return (
    <div className="space-y-4">
      {feedback ? <Alert tone={feedback.tone}>{feedback.text}</Alert> : null}

      {all.length === 0 ? (
        <Card><CardBody><p className="text-sm text-muted">Nada em aberto com esta pessoa.</p></CardBody></Card>
      ) : (
        <>
          <Card>
            <CardBody className="grid gap-3 sm:grid-cols-3">
              <Field label="Motivo" htmlFor="handoff-kind">
                <Select id="handoff-kind" value={kind} onChange={(e) => setKind(e.target.value as "DEPARTURE" | "VACATION")}>
                  <option value="DEPARTURE">Saída ou suspensão</option>
                  <option value="VACATION">Férias</option>
                </Select>
              </Field>
              {kind === "VACATION" ? (
                <Field label="Data de volta" htmlFor="handoff-return">
                  <Input id="handoff-return" type="date" min={minReturn} value={returnOn} onChange={(e) => setReturnOn(e.target.value)} />
                </Field>
              ) : null}
              <Field label="Passar tudo para" htmlFor="handoff-all">
                <Select id="handoff-all" value="" onChange={(e) => e.target.value && setTo(Object.fromEntries(all.map((i) => [`${i.type}:${i.id}`, e.target.value])))}>
                  <option value="">Escolher…</option>
                  {options}
                </Select>
              </Field>
            </CardBody>
          </Card>

          {groups.filter((g) => g.items.length).map((g) => (
            <Card key={g.type}>
              <CardHeader title={`${g.label} (${g.items.length})`} />
              <ul className="divide-y divide-border">
                {g.items.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{i.title} {i.confidential ? <Badge tone="warning">Sigiloso</Badge> : null}</div>
                      <div className="text-xs text-muted">{i.detail}</div>
                    </div>
                    <Select aria-label={`Passar ${i.title} para`} className="h-8 w-52" value={to[`${g.type}:${i.id}`] ?? ""} onChange={(e) => setTo((cur) => ({ ...cur, [`${g.type}:${i.id}`]: e.target.value }))}>
                      <option value="">Manter como está</option>
                      {options}
                    </Select>
                  </li>
                ))}
              </ul>
            </Card>
          ))}

          {hasConfidential ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={grant} onChange={(e) => setGrant(e.target.checked)} />
              <span>Autorizo dar acesso aos processos sigilosos a quem vai receber os itens.</span>
            </label>
          ) : null}
          <Button loading={pending} disabled={!chosen.length || (kind === "VACATION" && !returnOn)} onClick={submit}>
            Repassar {chosen.length} {plural(chosen.length, "item", "itens")}
          </Button>
        </>
      )}

      {history.length ? (
        <Card>
          <CardHeader title="Passagens anteriores" />
          <ul className="divide-y divide-border">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                <div>
                  <div>{h.text}</div>
                  {h.status ? <div className="text-xs text-muted">{h.status}</div> : null}
                </div>
                {h.canReturn ? <Button size="sm" variant="secondary" disabled={pending} onClick={() => giveBack(h.id)}>Devolver carteira</Button> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
