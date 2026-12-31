import type { Metadata } from "next";
import { PriceSurveyForm } from "@/modules/platform/wave9-controls";

export const metadata: Metadata = { title: "Pesquisa de preço — LegalOS", robots: { index: false, follow: false } };

export default function PriceSurveyPage() {
  return (
    <main className="mx-auto max-w-lg px-4 py-10">
      <h1 className="mb-2 text-2xl font-semibold">Quanto vale o LegalOS para o seu escritório?</h1>
      <p className="mb-6 text-sm text-muted">Quatro valores, menos de um minuto. A resposta é anônima e serve para acertar os planos.</p>
      <PriceSurveyForm />
    </main>
  );
}
