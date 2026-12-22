import { expect, it, vi } from "vitest";
import { syncLegalMailHistory } from "@/server/services/legalmail-history.service";
import { makeOrgWithOwner } from "./helpers";

it("does not query LegalMail history for an office outside the pilot", async () => {
  const office = await makeOrgWithOwner("legalmail-history-no-pilot");
  const fetcher = vi.fn<typeof fetch>();
  await expect(syncLegalMailHistory(office.ctx, "00000000-0000-4000-8000-000000000001", fetcher))
    .rejects.toThrow("importação de histórico pelo LegalMail não está liberada");
  expect(fetcher).not.toHaveBeenCalled();
});
