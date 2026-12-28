import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Prazo não encontrado ou sem acesso" listHref="/prazos" listLabel="Ver prazos" />;
}
