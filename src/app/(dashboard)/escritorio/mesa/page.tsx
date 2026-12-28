import { redirect } from "next/navigation";

/** Minha Mesa foi fundida ao Jurídico (mesmos cartões, com seletor Meus/Escritório). */
export default function MesaPage() {
  redirect("/escritorio/juridico");
}
