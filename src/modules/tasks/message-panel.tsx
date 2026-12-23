import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SendToClient } from "@/modules/whatsapp/send-to-client";
import type { TaskMessageView } from "@/server/services/message-draft.service";

/** Aba "Mensagem" da tarefa. Nada sai sem o clique em Enviar. */
export function TaskMessagePanel({ taskId, view }: { taskId: string; view: TaskMessageView }) {
  return (
    <Card data-testid="task-message">
      <CardHeader title="Mensagem ao cliente" description={view.canAsk ? "Ao abrir, a IA lê a tarefa e sugere o texto. Revise antes de enviar." : "Escreva e revise a mensagem antes de enviar."} />
      <CardBody className="space-y-3">
        {view.notice ? <p className="text-xs text-muted">{view.notice}</p> : null}
        {view.targets.length === 0 ? <p className="text-sm text-muted">Esta tarefa não tem cliente. Vincule um cliente ou um processo à tarefa.</p> : null}
        {view.targets.map((t) => <SendToClient key={t.clientId} target={t} source="task" caseId={view.caseId ?? undefined} ai={view.canAsk ? { kind: "task", id: taskId } : undefined} />)}
      </CardBody>
    </Card>
  );
}
