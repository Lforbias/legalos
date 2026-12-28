import { formatYmd } from "@/lib/dates/ymd";

/** Compromisso só para leitura: quem não pode alterar confere os dados e pede a mudança a quem pode. */
export function EventSummary({ note, date, allDay, startTime, endTime, location, description, caseTitle, clientName }: {
  note: boolean;
  date: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  location: string;
  description: string;
  caseTitle?: string | null;
  clientName?: string | null;
}) {
  const rows = [
    ["Data", formatYmd(date)],
    ["Horário", allDay ? "Dia todo" : [startTime, endTime].filter(Boolean).join(" às ")],
    ["Local / link", location],
    ["Processo", caseTitle],
    ["Cliente", clientName],
    ["Descrição", description],
  ].filter((r): r is [string, string] => Boolean(r[1]));
  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <dl className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="text-muted">Somente leitura. Peça a alteração ao advogado.</p> : null}
    </div>
  );
}
