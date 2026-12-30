import { Badge } from "@/components/ui/badge";

/** Peças comuns das telas de conteúdo, suporte e sistema da administração. */

/** Tabela com rolagem própria: no celular só a tabela rola, o título do cartão fica parado. */
export function Table({ caption, head, children, testId }: { caption: string; head: React.ReactNode[]; children: React.ReactNode; testId?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border">
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-3 py-2 text-left text-xs font-medium text-muted first:pl-5">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:px-3 [&_td]:py-2 [&_td:first-child]:pl-5 [&_tr]:border-b [&_tr]:border-border [&_tr:last-child]:border-0">{children}</tbody>
      </table>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="p-6 text-center text-sm text-muted">{children}</p>;
}

/** Atalhos para as seções da própria página. */
export function SectionNav({ label, groups }: { label: string; groups: { title?: string; links: [id: string, label: string][] }[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
      {groups.map((g, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          {g.title ? <span className="font-medium text-muted">{g.title}</span> : null}
          {g.links.map(([id, text]) => (
            <a key={id} href={`#${id}`} className="rounded-full border border-border bg-surface px-3 py-1 hover:text-fg">{text}</a>
          ))}
        </div>
      ))}
    </nav>
  );
}

export function FlagList({ flags }: { flags: { name: string; configured: boolean }[] }) {
  return (
    <ul className="grid gap-1 sm:grid-cols-2">
      {flags.map((f) => (
        <li key={f.name}>{f.configured ? <Badge tone="success">configurado</Badge> : <Badge tone="warning">ausente</Badge>} <span className="ml-1 break-words">{f.name}</span></li>
      ))}
    </ul>
  );
}
