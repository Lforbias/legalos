import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { completeProposal, createProposal, decideProposal, listApprovedProposals, listProposals } from "@/server/services/approvals.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("fila de aprovação de mudanças", () => {
  let pc: PlatformCtx;
  const input = { title: "Ajustar filtro de prazos", area: "UX", summary: "Corrige o filtro de prazos no celular." };

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    const admin = await makeUser("ap-admin");
    const s = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(s.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("dono de escritório não lista nem decide", async () => {
    const { owner } = await makeOrgWithOwner("ap-A");
    const p = await createProposal(input);
    const notAdmin = { userId: owner.id, meta: META };
    await expect(listProposals(notAdmin)).rejects.toThrow(ForbiddenError);
    await expect(decideProposal(notAdmin, p.id, "APPROVED")).rejects.toThrow(ForbiddenError);
  });

  it("só conclui depois de aprovada e não decide duas vezes", async () => {
    const p = await createProposal(input);
    await expect(completeProposal(p.id, "feito")).rejects.toThrow(ValidationError);
    await decideProposal(pc, p.id, "APPROVED", "  pode fazer ", "voltar a versão anterior");
    await expect(decideProposal(pc, p.id, "REJECTED")).rejects.toThrow(NotFoundError);
    expect((await listApprovedProposals()).find((x) => x.id === p.id)?.adminNote).toBe("pode fazer");
    await completeProposal(p.id, "feito");
    expect((await db.changeProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("DONE");
  });

  it("recusada não entra na fila", async () => {
    const p = await createProposal(input);
    await decideProposal(pc, p.id, "REJECTED");
    expect((await listApprovedProposals()).some((x) => x.id === p.id)).toBe(false);
    await expect(completeProposal(p.id, "feito")).rejects.toThrow(ValidationError);
  });
});
