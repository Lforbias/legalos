"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { requireTenant } from "@/server/session";
import { createFeedbackReport, setFeedbackReportStatus } from "@/server/services/feedback.service";
import { FEEDBACK_ATTACHMENT_MAX_BYTES, FEEDBACK_STATUSES } from "./constants";
import { ERROR_REF_COOKIE } from "./error-ref";

/** Botão flutuante: grava o reporte do usuário no escritório ativo. */
export async function sendFeedbackAction(formData: FormData): Promise<ActionState<{ id: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const file = formData.get("file");
    let upload: { name: string; buffer: Buffer } | null = null;
    if (file instanceof File && file.size > 0) {
      if (file.size > FEEDBACK_ATTACHMENT_MAX_BYTES) throw new ValidationError("Anexo muito grande.", { file: ["O anexo pode ter no máximo 900 KB."] });
      upload = { name: file.name, buffer: Buffer.from(await file.arrayBuffer()) };
    }
    let client: unknown = {};
    try {
      client = JSON.parse(String(formData.get("client") ?? "{}"));
    } catch {
      client = {};
    }
    const r = await createFeedbackReport(
      ctx,
      {
        kind: String(formData.get("kind") ?? ""),
        description: String(formData.get("description") ?? ""),
        pageUrl: String(formData.get("pageUrl") ?? "/"),
        client: client && typeof client === "object" && !Array.isArray(client) ? client : {},
      },
      upload,
      (await cookies()).get(ERROR_REF_COOKIE)?.value,
    );
    return { id: r.id };
  });
}

/** Área da plataforma: muda o status (e a anotação interna) de um reporte. */
export async function setFeedbackStatusAction(id: string, status: string, note?: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await setFeedbackReportStatus(pc, parse(uuidSchema, id), parse(z.enum(FEEDBACK_STATUSES), status), note === undefined ? undefined : parse(z.string().max(2000).nullable(), note));
    revalidatePath("/admin/reportes");
    return undefined;
  });
}
