import type { Metadata } from "next";
import { BookDemoForm } from "@/modules/platform/wave10-controls";
import { listDemoSlots } from "@/server/services/platform-wave10.service";

export const metadata: Metadata = { title: "Agendar demonstração — LegalOS", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function BookDemoPage() {
  const slots = await listDemoSlots(false);
  return (
    <main className="mx-auto max-w-lg px-4 py-10">
      <h1 className="mb-2 text-2xl font-semibold">Agende uma demonstração do LegalOS</h1>
      <p className="mb-6 text-sm text-muted">Escolha um horário (de São Paulo). Usamos seus dados só para falar sobre a demonstração.</p>
      <BookDemoForm slots={slots} />
    </main>
  );
}
