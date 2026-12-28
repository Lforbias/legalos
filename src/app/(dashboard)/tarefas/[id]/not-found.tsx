import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Tarefa não encontrada ou sem acesso" listHref="/tarefas" listLabel="Ver tarefas" />;
}
