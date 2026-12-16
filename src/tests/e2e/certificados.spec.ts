import { test } from "@playwright/test";
import { expectRetired } from "./box-retired-checks";

test("Credenciais judiciais antigas continuam retiradas (o cofre de certificados foi religado)", async ({ request }) => {
  await expectRetired(request, ["/configuracoes/credenciais"]);
});
