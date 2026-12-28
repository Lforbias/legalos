import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Lançamento não encontrado ou sem acesso" listHref="/financeiro/lancamentos" listLabel="Ver lançamentos" />;
}
