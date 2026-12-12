import type { MonitorRow } from "@/server/services/djen.service";

export type MonitorView = {
  id: string; label: string; kind: "OAB" | "NAME" | "DOCUMENT"; oabNumber: string | null; oabUf: string | null; searchTerm: string | null; personType: string | null;
  requireTerms: string[]; excludeTerms: string[]; courts: string[]; recipientIds: string[]; autoDiscardDuplicates: boolean;
  enabled: boolean; lastSyncAt: string | null; lastStatus: string | null; lastMessage: string | null; defaultAssigneeId: string | null; defaultTeamId: string | null;
};

export function monitorView(m: MonitorRow): MonitorView {
  return {
    id: m.id, label: m.label, kind: m.kind === "NAME" || m.kind === "DOCUMENT" ? m.kind : "OAB", oabNumber: m.oabNumber, oabUf: m.oabUf, searchTerm: m.searchTerm, personType: m.personType,
    requireTerms: m.requireTerms, excludeTerms: m.excludeTerms, courts: m.courts, recipientIds: m.recipientIds, autoDiscardDuplicates: m.autoDiscardDuplicates,
    enabled: m.enabled, lastSyncAt: m.lastSyncAt ? m.lastSyncAt.toISOString() : null, lastStatus: m.lastStatus, lastMessage: m.lastMessage, defaultAssigneeId: m.defaultAssigneeId, defaultTeamId: m.defaultTeamId,
  };
}
