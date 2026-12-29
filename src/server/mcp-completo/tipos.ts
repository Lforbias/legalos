export type Fn = (...args: unknown[]) => unknown;
export type CatalogParam = { name: string; optional: boolean; schema: Record<string, unknown>; zod?: () => Promise<unknown> };
export type CatalogEntry = {
  id: string;
  kind: "acao" | "consulta" | "rota";
  title: string;
  keywords: string;
  params?: CatalogParam[];
  write: boolean;
  /** Apaga, envia, paga, encerra…: a chamada exige `confirmar: true`. */
  confirm: boolean;
  /** Consulta sem checagem própria de permissão: só sócio e administrador. */
  gestorOnly: boolean;
  load: () => Promise<Fn>;
};
