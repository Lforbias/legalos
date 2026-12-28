import { jsonOk, v1Route } from "@/lib/api/v1";
import { BOX_AVAILABLE, isBoxEvent } from "@/lib/box-retirement";
import { samplePayload, webhookCatalog, WILDCARD_ALL } from "@/lib/webhooks/events";

export const dynamic = "force-dynamic";

/** Catálogo de eventos de webhook, agrupado por área, com exemplo de carga de cada evento. Exige chave de API com tools:read. */
export const GET = v1Route("tools:read", async () => {
  const groups = webhookCatalog((t) => BOX_AVAILABLE || !isBoxEvent(t));
  return jsonOk({
    data: {
      wildcards: { all: WILDCARD_ALL, group: "<grupo>.*" },
      signature: { header: "x-legalos-signature", format: "t=<unix>,v1=<hex do HMAC-SHA256 de `${t}.${corpo}`>", eventHeader: "x-legalos-event", deliveryHeader: "x-legalos-delivery" },
      groups: groups.map((g) => ({ key: g.key, label: g.label, wildcard: g.wildcard, events: g.events.map((e) => ({ type: e.type, label: e.label, sample: samplePayload(e.type) })) })),
    },
  });
});
