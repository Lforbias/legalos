import Link from "next/link";
import { AlarmClock, AlertTriangle } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { clockWatch, noticeClock } from "@/server/services/notice-clock.service";
import { plural } from "@/lib/format/plural";

const br = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : "—");
const BASE = "/escritorio/juridico/publicacoes";

type One = NonNullable<Awaited<ReturnType<typeof noticeClock>>>;

function line(c: One["clock"]): string {
  if (c.via === "diario") return `Publicada no Diário em ${br(c.intimationDate)}: o prazo começa em ${br(c.startDate)}.`;
  if (c.state === "CIENCIA_REGISTRADA") return `Ciência registrada no tribunal em ${br(c.intimationDate)}: o prazo começa em ${br(c.startDate)}.`;
  if (c.state === "TACITA_OCORRIDA") return `Ninguém abriu o expediente: a ciência automática ocorreu em ${br(c.intimationDate)} e o prazo começou em ${br(c.startDate)}.`;
  return c.daysToTacit === 0
    ? `Vira ciência automática HOJE (${br(c.tacitDate)}), mesmo sem abrir. O prazo começa em ${br(c.startDate)}.`
    : `Vira ciência automática em ${c.daysToTacit} ${plural(c.daysToTacit, "dia", "dias")}, em ${br(c.tacitDate)}, mesmo sem abrir. O prazo começa em ${br(c.startDate)}.`;
}

/** Cartão "Relógio do prazo" na tela da publicação. */
export function NoticeClockCard({ data }: { data: One }) {
  const urgent = data.clock.state === "TACITA_PENDENTE" && (data.clock.daysToTacit ?? 99) <= 3;
  return (
    <Card data-testid="notice-clock">
      <CardHeader title="Relógio do prazo" description="Quando a intimação conta e quando o prazo começa. Expediente eletrônico vira ciência sozinho em 10 dias corridos (Lei 11.419, art. 5º, § 3º)." />
      <CardBody className="space-y-3 text-sm">
        <p className={`flex items-start gap-2 ${urgent ? "font-medium text-danger" : ""}`}><AlarmClock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{line(data.clock)}</p>
        {data.clock.courtDeadline ? <p className="text-xs text-muted">O tribunal informa prazo até {br(data.clock.courtDeadline)}.</p> : null}
        {data.twin ? (
          <div className={`rounded-lg border p-3 ${data.conflict ? "border-warning/50 bg-warning-bg" : "border-border"}`}>
            <p className="flex items-start gap-2 font-medium">{data.conflict ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden /> : null}O mesmo ato também chegou {data.twin.clock.via === "diario" ? "pelo Diário (DJEN)" : "como expediente no tribunal"}.</p>
            <p className="mt-1 text-muted">{line(data.twin.clock)}</p>
            {data.conflict ? <p className="mt-1">As datas de início divergem. Por segurança, conte a partir de <strong>{br(data.safeStart)}</strong> (a mais cedo).</p> : <p className="mt-1 text-muted">As duas vias dão o mesmo início.</p>}
            <Link href={`${BASE}/${data.twin.id}`} className="mt-1 inline-block text-xs text-primary-text hover:underline">Abrir a outra via</Link>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}

type Watch = Awaited<ReturnType<typeof clockWatch>>;

/** Faixa no topo da Central: o que vira ciência sozinho logo e onde as vias divergem. */
export function ClockStrip({ data }: { data: Watch }) {
  if (!data.soon.length && !data.conflicts.length) return null;
  return (
    <div className="mb-4 grid gap-3 md:grid-cols-2" data-testid="clock-strip">
      {data.soon.length ? (
        <div className="rounded-lg border border-danger/40 bg-danger-bg p-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-danger"><AlarmClock className="h-4 w-4" aria-hidden />{data.soon.length} {plural(data.soon.length, "expediente", "expedientes")} {plural(data.soon.length, "vira ciência sozinho", "viram ciência sozinhos")} em até 3 dias</p>
          <ul className="mt-2 space-y-1">
            {data.soon.slice(0, 6).map((s) => <li key={s.id}><Link className="hover:underline" href={`${BASE}/${s.id}`}>{s.caseNumber ?? s.title}</Link> <span className="text-muted">· {s.court ?? ""} · {s.daysToTacit === 0 ? "hoje" : `em ${s.daysToTacit} ${plural(s.daysToTacit, "dia", "dias")}`} · prazo começa {br(s.startDate)}</span></li>)}
          </ul>
        </div>
      ) : null}
      {data.conflicts.length ? (
        <div className="rounded-lg border border-warning/40 bg-warning-bg p-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-warning"><AlertTriangle className="h-4 w-4" aria-hidden />{data.conflicts.length} {plural(data.conflicts.length, "ato", "atos")} com datas diferentes no Diário e no tribunal</p>
          <ul className="mt-2 space-y-1">
            {data.conflicts.slice(0, 6).map((c) => <li key={c.id}><Link className="hover:underline" href={`${BASE}/${c.id}`}>{c.caseNumber ?? c.title}</Link> <span className="text-muted">· {c.starts.map((s) => `${s.via}: ${br(s.start)}`).join(" × ")} · use {br(c.safe)}</span></li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
