import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Compromisso não encontrado ou sem acesso" listHref="/agenda" listLabel="Ver agenda" />;
}
