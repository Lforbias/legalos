import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import type { NumberConnection } from "@/server/services/whatsapp-connection.service";

/** Aviso de queda (conexão por QR-Code) e hora do último recebimento de cada número ligado. */
export function ConnectionStatus({ numbers, timeZone, manage, chatOpen }: { numbers: NumberConnection[]; timeZone: string; manage: boolean; chatOpen: boolean }) {
  const on = numbers.filter((n) => n.enabled);
  if (on.length === 0) return null;
  const day = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone });
  const when = (iso: string) => {
    const d = new Date(iso);
    const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone });
    return day(d) === day(new Date()) ? `hoje às ${time}` : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone })} às ${time}`;
  };
  const down = on.filter((n) => n.connected === false);
  return (
    <>
      {down.map((n) => (
        <Alert key={n.id} tone="warning" className="m-2">
          <span data-testid="wa-down">
            WhatsApp desconectado: {n.label}{n.downSince ? ` (desde ${when(n.downSince)})` : ""}. Mensagens novas não estão chegando.
            {manage ? <> <Link className="underline" href="/atendimento/configuracoes">Reconectar</Link></> : " Avise quem administra o número."}
          </span>
        </Alert>
      ))}
      {/* No celular, com a conversa aberta, a linha de situação dá lugar às mensagens (o aviso de queda continua). */}
      <div className={`${chatOpen ? "hidden lg:flex" : "flex"} shrink-0 flex-wrap gap-x-4 gap-y-0.5 border-b border-border bg-surface px-3 py-1 text-[11px] text-muted sm:px-5`} data-testid="wa-connection">
        {on.map((n) => (
          <span key={n.id}>
            {on.length > 1 ? `${n.label}: ` : ""}
            {n.connected === null ? "" : n.connected ? "conectado · " : "desconectado · "}
            {n.lastReceivedAt ? `último recebimento ${when(n.lastReceivedAt)}` : "nenhum recebimento registrado"}
          </span>
        ))}
      </div>
    </>
  );
}
