import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Processo não encontrado ou sem acesso" listHref="/processos" listLabel="Ver processos" />;
}
