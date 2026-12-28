import { RecordNotFound } from "@/components/layout/record-not-found";

export default function NotFound() {
  return <RecordNotFound title="Documento não encontrado ou sem acesso" listHref="/documentos" listLabel="Ver documentos" />;
}
