import type { Metadata } from "next";
import NewActivityPage from "../../agenda/novo/page";

export const metadata: Metadata = { title: "Nova atividade" };

/** Mesma tela de "Nova atividade", já na aba Tarefa. Os parâmetros (processo, intimação, título) continuam valendo. */
export default async function NewTaskPage({ searchParams }: { searchParams: Promise<{ processo?: string; intimacao?: string; titulo?: string; origem?: string; data?: string }> }) {
  return <NewActivityPage searchParams={Promise.resolve({ ...(await searchParams), tipo: "tarefa" })} />;
}
