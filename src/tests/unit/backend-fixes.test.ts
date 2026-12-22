import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { downloadFile, DriveError, refreshAccessToken } from "@/lib/google/drive";

describe("correções de back-end (configuração e Drive)", () => {
  it("Server Actions aceitam os anexos de 8 MB prometidos", () => {
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe("9mb");
  });

  it("toda chamada ao Drive tem tempo limite", async () => {
    const signals: unknown[] = [];
    const f = (async (_url: unknown, init?: RequestInit) => { signals.push(init?.signal); return new Response(JSON.stringify({ access_token: "a" })); }) as typeof fetch;
    await refreshAccessToken({ clientId: "c", clientSecret: "s", refreshToken: "r" }, f);
    await downloadFile("t", "id", false, f);
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    const broken = (async () => new Response(new ReadableStream({ start: (c) => c.error(new Error("abort")) }))) as typeof fetch;
    await expect(downloadFile("t", "id", false, broken)).rejects.toBeInstanceOf(DriveError);
  });

  it("bpo e audience estão no agendador e são aceitos pelo chamador", () => {
    const install = readFileSync("scripts/server/install-cron.sh", "utf8");
    const call = readFileSync("scripts/server/cron-call.sh", "utf8");
    for (const job of ["bpo", "audience"]) {
      expect(install).toContain(`cron-call.sh ${job}\n`);
      expect(call).toMatch(new RegExp(`\\|${job}[|)]`));
    }
  });
});
