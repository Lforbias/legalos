import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Cliente não encontrado ou sem acesso" listHref="/clientes" listLabel="Ver clientes" />;
}
