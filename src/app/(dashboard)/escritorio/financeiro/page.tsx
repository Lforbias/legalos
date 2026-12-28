import { redirect } from "next/navigation";

/** A "Visão geral" do financeiro é uma só: a de /financeiro. */
export default function FinanceiroPage() {
  redirect("/financeiro");
}
