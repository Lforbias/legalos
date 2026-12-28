/** Quem é o cliente de uma atividade: o vinculado diretamente ou, na falta dele, o(s) cliente(s) do escritório no processo. */
export const activityClientSelect = {
  client: { select: { name: true, phone: true } },
} as const;
export const activityCaseSelect = {
  title: true,
  parties: { where: { isOurClient: true }, select: { name: true, client: { select: { phone: true } } }, orderBy: { name: "asc" }, take: 3 },
} as const;

type Row = {
  client?: { name: string; phone: string | null } | null;
  case?: { parties?: { name: string; client?: { phone: string | null } | null }[] } | null;
};

export function activityClient(row: Row): { name: string | null; phone: string | null } {
  if (row.client) return { name: row.client.name, phone: row.client.phone };
  const [first, ...rest] = row.case?.parties ?? [];
  if (!first) return { name: null, phone: null };
  return { name: rest.length ? `${first.name} e mais ${rest.length}` : first.name, phone: first.client?.phone ?? null };
}
