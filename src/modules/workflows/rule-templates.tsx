"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { createRuleAction } from "./actions";
import { EMPTY_RULE, type RuleInput } from "./schemas";

const MODELS: { title: string; text: string; rule: RuleInput }[] = [
  {
    title: "Processo novo",
    text: "Quando um processo for cadastrado, cria a tarefa de revisá-lo em 3 dias para o responsável.",
    rule: { ...EMPTY_RULE, name: "Revisar processo novo", trigger: "CASE_CREATED", taskTitle: "Revisar o processo {{gatilho}}", dueDays: "3", assigneeMode: "CASE_RESPONSIBLE" },
  },
  {
    title: "Documento recebido",
    text: "Quando um documento for enviado, cria a tarefa de conferi-lo em 2 dias para quem enviou.",
    rule: { ...EMPTY_RULE, name: "Conferir documento novo", trigger: "DOCUMENT_UPLOADED", taskTitle: "Conferir o documento {{gatilho}}", dueDays: "2" },
  },
  {
    title: "Cliente fechado",
    text: "Quando uma oportunidade virar cliente, cria a tarefa de pedir os documentos no dia seguinte.",
    rule: { ...EMPTY_RULE, name: "Pedir documentos ao cliente novo", trigger: "LEAD_WON", taskTitle: "Pedir os documentos de {{gatilho}}", dueDays: "1" },
  },
];

/** Tela de automações vazia: três regras prontas, ativadas com um clique. */
export function RuleTemplates() {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="space-y-3 p-4">
      <p className="text-sm text-muted">Nenhuma regra ainda. Comece por um modelo pronto (dá para mudar depois):</p>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <ul className="grid gap-3 md:grid-cols-3">
        {MODELS.map((m) => (
          <li key={m.title} className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <p className="text-sm font-medium">{m.title}</p>
            <p className="flex-1 text-xs text-muted">{m.text}</p>
            <Button
              size="sm"
              loading={busy === m.title}
              disabled={busy !== null}
              onClick={async () => {
                setBusy(m.title);
                setError(null);
                try {
                  const res = await createRuleAction(m.rule);
                  if (res.ok) return router.refresh();
                  setError(res.message ?? "Não foi possível ativar a regra.");
                } catch {
                  setError("Sem conexão: confira se a regra foi criada antes de tentar de novo.");
                }
                setBusy(null);
              }}
            >
              Ativar
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
