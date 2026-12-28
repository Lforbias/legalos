import { elapsedLabel, hoursUntilDue, isSignatureOverdue, isSignatureVeryOverdue } from "@/lib/signatures/elapsed";
import type { AssinaAiStatus } from "@/server/services/assinaai.service";
import type { SignatureRow } from "@/server/services/signature.service";
import type { AssinaAiStatusView } from "./assinaai-ui";
import type { SignatureView } from "./signature-ui";

const day = (d: Date, tz: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" }).format(d);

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
    id: r.id, title: r.title, kind: r.kind, signerName: r.signerName, signerEmail: r.signerEmail, signerPhone: r.signerPhone, documentUrl: r.documentUrl, signedUrl: r.signedUrl, provider: r.provider,
    status: r.status, sentLabel: when(r.sentAt, tz), elapsed: elapsedLabel(r.sentAt, now), dueLabel: dueLabel(r, now),
    tone: isSignatureVeryOverdue(r, now) ? "very-late" : isSignatureOverdue(r, now) ? "late" : "ok",
    remindersCount: r.remindersCount, signedDocumentId: r.signedDocumentId ?? null, client: r.client, case: r.case,
    legalos: r.provider === "LEGALOS" ? { requireIdentity: r.requireIdentity, signers: r.signers.map((x) => ({ id: x.id, position: x.position, name: x.name, status: x.status, channel: x.channel, hasPhone: Boolean(x.phone), identity: x.identityChecks[0] ? { decision: x.identityChecks[0].decision, ocrStatus: x.identityChecks[0].ocrStatus } : null })), sequential: r.sequential, expired: Boolean(r.expiredAt), expiresLabel: r.expiresAt ? day(r.expiresAt, tz) : null, finalDocumentId: r.finalDocumentId } : null,
  }));
}

export function toAssinaAiStatusView(s: AssinaAiStatus, tz: string): AssinaAiStatusView {
  return { connected: s.connected, keyHint: s.keyHint, planName: s.planName, lastStatus: s.lastStatus, lastMessage: s.lastMessage, lastEventLabel: s.lastEventAt ? when(s.lastEventAt, tz) : null, webhookActive: s.webhookActive };
}
