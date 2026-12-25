/** Itens aprovados em 24/12/2026: versão da Graph API (5) e leitura de reação/edição/exclusão/citação da Meta (8). */
import { describe, expect, it } from "vitest";
import { waConfigFromEnv } from "@/lib/whatsapp/client";
import { parseWebhook } from "@/lib/whatsapp/parse";

describe("versão da Graph API", () => {
  it("usa a vigente por padrão e respeita a variável", () => {
    expect(waConfigFromEnv({} as unknown as NodeJS.ProcessEnv).version).toBe("v27.0");
    expect(waConfigFromEnv({ WHATSAPP_API_VERSION: " v28.0 " } as unknown as NodeJS.ProcessEnv).version).toBe("v28.0");
  });
});

describe("webhook da Meta: ações sobre mensagens", () => {
  const payload = (messages: unknown[]) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1" }, messages } }] }] });
  const base = { from: "5571999998888", timestamp: "1780000000" };

  it("reação, retirada de reação, edição, exclusão e resposta", () => {
    const [change] = parseWebhook(payload([
      { ...base, id: "a", type: "reaction", reaction: { message_id: "wamid.X", emoji: "👍" } },
      { ...base, id: "b", type: "reaction", reaction: { message_id: "wamid.X" } },
      { ...base, id: "c", type: "edit", edit: { original_message_id: "wamid.X", message: { type: "text", text: { body: "corrigido" } } } },
      { ...base, id: "d", type: "revoke", revoke: { original_message_id: "wamid.X" } },
      { ...base, id: "e", type: "text", text: { body: "sim" }, context: { from: "551130000000", id: "wamid.Y" } },
    ]));
    expect(change!.actions.map((a) => [a.kind, a.target, a.value])).toEqual([["reaction", "wamid.X", "👍"], ["reaction", "wamid.X", null], ["edit", "wamid.X", "corrigido"], ["delete", "wamid.X", null]]);
    expect(change!.messages).toHaveLength(1);
    expect(change!.messages[0]!.replyTo).toBe("wamid.Y");
  });
});
