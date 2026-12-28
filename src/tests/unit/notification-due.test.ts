import { describe, expect, it } from "vitest";
import { byDueDate, onePerDueItem } from "@/lib/notifications/due";

const n = (kind: string, link: string, due: string) => ({ kind, link, dedupeKey: `deadline:x:${due}:s` });

describe("avisos de prazo", () => {
  it("fica um por prazo (o mais novo) e ordena pelo vencimento", () => {
    const list = [n("deadline.soon", "/prazos/b", "2026-12-29"), n("deadline.today", "/prazos/a", "2026-12-27"), n("deadline.soon", "/prazos/a", "2026-12-27")];
    expect(byDueDate(onePerDueItem(list)).map((x) => x.kind + x.link)).toEqual(["deadline.today/prazos/a", "deadline.soon/prazos/b"]);
  });
});
