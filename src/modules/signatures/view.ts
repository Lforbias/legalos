import { elapsedLabel, hoursUntilDue, isSignatureOverdue, isSignatureVeryOverdue } from "@/lib/signatures/elapsed";
import type { SignatureRow } from "@/server/services/signature.service";
import type { SignatureView } from "./signature-ui";

const when = (d: Date, tz: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);

function dueLabel(r: SignatureRow, now: Date): string | null {
  if (r.status !== "PENDING") return null;
  const h = hoursUntilDue(r, now);
  if (h > 0) return h < 48 ? `cobrar em ${h} h` : `cobrar em ${Math.round(h / 24)} dias`;
  const late = -h;
  return late < 48 ? `prazo de cobrança passou há ${late} h` : `prazo de cobrança passou há ${Math.round(late / 24)} dias`;
}

export function toSignatureViews(rows: SignatureRow[], tz: string, now: Date = new Date()): SignatureView[] {
  return rows.map((r) => ({
    id: r.id, title: r.title, kind: r.kind, signerName: r.signerName, signerEmail: r.signerEmail, signerPhone: r.signerPhone, documentUrl: r.documentUrl, signedUrl: r.signedUrl,
    status: r.status, sentLabel: when(r.sentAt, tz), elapsed: elapsedLabel(r.sentAt, now), dueLabel: dueLabel(r, now),
    tone: isSignatureVeryOverdue(r, now) ? "very-late" : isSignatureOverdue(r, now) ? "late" : "ok",
    remindersCount: r.remindersCount, client: r.client, case: r.case,
  }));
}
