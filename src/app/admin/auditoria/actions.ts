"use server";

import { revalidatePath } from "next/cache";
import { requirePlatform } from "@/server/platform";
import { verifyAuditChainAsPlatform } from "@/server/services/platform-audit-chain.service";

export async function verifyAuditChainAction(): Promise<void> {
  const { pc } = await requirePlatform();
  await verifyAuditChainAsPlatform(pc);
  revalidatePath("/admin/auditoria");
}
