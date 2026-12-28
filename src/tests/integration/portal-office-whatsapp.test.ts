import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { officeWhatsapp } from "@/server/services/portal.service";
import { makeOrgWithOwner } from "./helpers";

describe("telefone do escritório no portal sem acesso", () => {
  it("devolve só o número do próprio escritório, o principal primeiro, e nada quando desligado", async () => {
    const A = await makeOrgWithOwner("portal-tel-A");
    const B = await makeOrgWithOwner("portal-tel-B");
    expect(await officeWhatsapp(A.ctx)).toBeNull();

    await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Extra", isPrimary: false, phoneNumberId: `tel-extra-${A.org.id}`, tokenEnc: "x", displayPhone: "+55 11 90000-0002" } });
    const main = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Principal", isPrimary: true, phoneNumberId: `tel-main-${A.org.id}`, tokenEnc: "x", displayPhone: "+55 11 90000-0001" } });
    expect(await officeWhatsapp(A.ctx)).toBe("+55 11 90000-0001");
    expect(await officeWhatsapp(B.ctx)).toBeNull();

    await db.whatsappAccount.update({ where: { id: main.id }, data: { enabled: false } });
    expect(await officeWhatsapp(A.ctx)).toBe("+55 11 90000-0002");
  });
});
