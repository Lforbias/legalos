import { formatDateTime } from "@/lib/dates/format";

/** Mensagem em linguagem simples sobre uma movimentação, para a pessoa revisar antes de enviar (nunca sai sozinha). */
export function movementMessage(name: string, event: { title: string; occurredAt: Date | string }, timezone: string, client: string | null | undefined): string {
  const first = name.split(" ")[0];
  const day = formatDateTime(new Date(event.occurredAt), timezone).slice(0, 10);
  return client
    ? `Olá, ${first}! Novidade no seu processo em ${day}: ${client}. Qualquer dúvida, estamos à disposição.`
    : `Olá, ${first}! Houve uma movimentação no seu processo em ${day}: ${event.title}. Qualquer dúvida, estamos à disposição.`;
}
