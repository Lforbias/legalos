import { formatDateTime } from "@/lib/dates/format";
import type { requirePlatform } from "@/server/platform";

export type PC = Awaited<ReturnType<typeof requirePlatform>>["pc"];

export const when = (d: Date | null) => (d ? formatDateTime(d) : "—");
export const summaryText = (s: unknown) => Object.entries(s as Record<string, unknown>).map(([k, v]) => `${k}: ${String(v)}`).join(" · ");
