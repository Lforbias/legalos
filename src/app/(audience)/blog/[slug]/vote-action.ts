"use server";

import { RateLimiter } from "@/lib/security/rate-limit";
import { post } from "@/server/audience/store";
import { getRequestMeta } from "@/server/session";
import { votePost } from "@/server/services/platform-ops.service";

const limiter = new RateLimiter(1, 24 * 60 * 60_000);

export async function votePostAction(slug: string, useful: boolean): Promise<{ ok: boolean }> {
  const { ipAddress } = await getRequestMeta();
  // só post publicado, e um voto por endereço por dia
  if (typeof slug !== "string" || !(await post(slug))) return { ok: false };
  if (limiter.check(`${ipAddress ?? "?"}:${slug}`)) await votePost(slug, useful === true);
  return { ok: true };
}
