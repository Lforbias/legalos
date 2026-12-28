import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ certs: vi.fn(), members: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ db: { certificate: { findMany: m.certs }, membership: { findMany: m.members } } }));
vi.mock("@/server/services/notification.service", () => ({ notify: m.notify }));
vi.mock("@/server/services/audit.service", () => ({ audit: vi.fn() }));

import { runCertificateExpiryCheck } from "@/server/services/certificate.service";
import { courtStatus, type CourtEnv } from "@/modules/court-catalog/court-status";
import type { LinkCourtRow } from "@/server/services/court-linkage.service";

const DAY = 86_400_000;
const now = new Date("2026-12-28T12:00:00Z");

describe("aviso de certificado vencendo (sem depender do Box)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.members.mockResolvedValue([]);
    m.notify.mockResolvedValue(1);
  });
  afterEach(() => vi.clearAllMocks());

  it("avisa nas faixas de 30, 7 e 0 dias, com link que não é descartado", async () => {
    m.certs.mockResolvedValue([20, 5, -1].map((d) => ({ id: `c${d}`, label: "A1", organizationId: "o", ownerUserId: "u", notAfter: new Date(now.getTime() + d * DAY) })));
    const onCreated = vi.fn(async () => {});
    expect(await runCertificateExpiryCheck("o", now, onCreated)).toBe(3);
    const sent = m.notify.mock.calls.map((c) => c[0]);
    expect(sent.map((s) => s.dedupeKey)).toEqual(["cert-expiry:c20:30", "cert-expiry:c5:7", "cert-expiry:c-1:expired"]);
    expect(sent.every((s) => s.link.startsWith("/escritorio/juridico/fontes"))).toBe(true);
    expect(onCreated).toHaveBeenCalledTimes(3);
  });

  it("o que já foi avisado não repete o e-mail", async () => {
    m.certs.mockResolvedValue([{ id: "c", label: "A1", organizationId: "o", ownerUserId: "u", notAfter: new Date(now.getTime() + DAY) }]);
    m.notify.mockResolvedValue(0);
    const onCreated = vi.fn(async () => {});
    expect(await runCertificateExpiryCheck("o", now, onCreated)).toBe(0);
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe("tela de fontes", () => {
  const env: CourtEnv = { enabled: true, hasPjeIdentity: true, hasDjen: true, uncovered: {} };
  const access = { id: "a", label: "TRT2", system: "pje", target: "trt2-1g", enabled: true, status: "CONNECTED", statusMessage: null as string | null, lastLoginAt: null, lastSyncAt: null, mine: true, ownerName: "Ana" };
  const row: LinkCourtRow = { court: "TRT2", cases: 1, monitored: 1, synced: 1, syncedRecently: 0, failed: 0, never: 0, stale: 1, staleDays: 3, automation: "acervo", inProgress: false, connectors: [{ system: "pje", degree: "1", label: "" }], accesses: [access], lastJob: null, diagnosis: { tone: "warning", title: "Dados parados", detail: "x" }, problemCases: [] };

  it("dado parado usa o limite do tribunal", () => {
    expect(courtStatus(row, env)).toMatchObject({ badge: "Dados parados", text: expect.stringContaining("há mais de 3 dias") });
  });

  it("acesso desligado por bloqueio aparece como Bloqueado", () => {
    const off = { ...access, enabled: false, status: "NEEDS_ACTION", statusMessage: "O PJe informou bloqueio ou excesso de tentativas." };
    expect(courtStatus({ ...row, accesses: [off] }, env)).toMatchObject({ group: "resolve", tone: "danger", badge: "Bloqueado" });
  });
});
