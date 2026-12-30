import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates/format";
import { categories } from "@/lib/audience/policy";
import type { Post } from "@/server/audience/store";
import { manage } from "../actions";
import { Check, Section, TextField } from "./shared";

export type Source = { id: string; name: string; url: string; last_error: string; last_checked_at: Date | null };
export type Snapshot = { id: string; name: string; body: string; fetched_at: Date };

const STATUS: Record<string, { tone: "success" | "warning" | "neutral"; label: string }> = {
  draft: { tone: "warning", label: "Rascunho" },
  published: { tone: "success", label: "Publicado" },
  archived: { tone: "neutral", label: "Arquivado" },
};

const day = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");

export function PostList({ posts }: { posts: Post[] }) {
  return (
    <Section id="publicacoes" title="Publicações">
      {!posts.length ? <p className="text-center text-muted">Nenhum rascunho cadastrado.</p> : (
        <ul className="divide-y divide-border">
          {posts.map((p) => (
            <li key={p.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <h3 className="break-words font-semibold">{p.title}</h3>
              <p className="flex flex-wrap items-center gap-3">
                <Badge tone={STATUS[p.status]?.tone ?? "neutral"}>{STATUS[p.status]?.label ?? p.status}</Badge>
                <Link href={`/admin/conteudo?editar=${p.id}#rascunho`} className="underline">Editar</Link>
                {p.status === "published" ? <Link href={`/blog/${p.slug}`} className="underline">Abrir post</Link> : null}
              </p>
              <p className="text-muted">{p.summary}</p>
              {p.status === "draft" ? (
                <form action={manage} className="space-y-2">
                  <input type="hidden" name="action" value="publish" />
                  <input type="hidden" name="id" value={p.id} />
                  <Check name="review" required>Fonte, vigência, números e prazos conferidos pelo responsável jurídico</Check>
                  <Check name="urgent">Urgência: publicar além do limite de um post por dia</Check>
                  <Button type="submit" size="sm">Aprovar e publicar</Button>
                </form>
              ) : null}
              <form action={manage}>
                <input type="hidden" name="action" value="archive" />
                <input type="hidden" name="id" value={p.id} />
                <Button type="submit" size="sm" variant="secondary">Arquivar</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function DraftForm({ edit }: { edit?: Post }) {
  const scope = "rascunho";
  return (
    <Section id="rascunho" title={edit ? "Editar post e devolver à revisão" : "Novo rascunho"}>
      {/* key: troca de post em edição recarrega os valores dos campos */}
      <form key={edit?.id ?? "novo"} action={manage} className="space-y-4">
        <input name="action" type="hidden" value="draft" />
        {edit ? <input name="id" type="hidden" value={edit.id} /> : null}
        <div className="grid gap-4 md:grid-cols-2">
          <TextField scope={scope} name="slug" label="Endereço (ex.: nova-regra-cnj)" value={edit?.slug} />
          <TextField scope={scope} name="title" label="Título com assunto e data" value={edit?.title} />
        </div>
        <Field label="Área" htmlFor="rascunho-category">
          <Select id="rascunho-category" name="category" defaultValue={edit?.category}>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </Field>
        {([["summary", "Resumo em 3 linhas", 3], ["practical", "O que muda na prática", 7], ["applies", "Para quem e desde quando", 3]] as const).map(([k, l, rows]) => (
          <Field key={k} label={l} htmlFor={`rascunho-${k}`}>
            <Textarea id={`rascunho-${k}`} name={k} required rows={rows} defaultValue={edit?.[k] ?? ""} />
          </Field>
        ))}
        <div className="grid gap-4 md:grid-cols-2">
          <TextField scope={scope} name="source_url" label="Link oficial HTTPS (.gov.br ou .jus.br)" value={edit?.source_url} type="url" />
          <TextField scope={scope} name="source_name" label="Nome do documento / órgão" value={edit?.source_name} />
          <TextField scope={scope} name="source_date" label="Data da fonte" value={day(edit?.source_date)} type="date" />
          <TextField scope={scope} name="accessed_at" label="Data de acesso à fonte" value={day(edit?.accessed_at)} type="date" />
        </div>
        <Field label="Ferramenta relacionada" htmlFor="rascunho-tool">
          <Select id="rascunho-tool" name="tool" defaultValue={edit?.tool}>
            <option value="prazos">Prazos</option>
            <option value="rescisao">Rescisão</option>
          </Select>
        </Field>
        <Field label="Correção / histórico da alteração" htmlFor="rascunho-correction">
          <Textarea id="rascunho-correction" name="correction" rows={3} defaultValue={edit?.correction ?? ""} />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">Salvar como rascunho</Button>
          {edit ? <Link href="/admin/conteudo#rascunho" className="underline">Cancelar edição</Link> : null}
        </div>
      </form>
    </Section>
  );
}

export function Sources({ sources, snapshots }: { sources: Source[]; snapshots: Snapshot[] }) {
  return (
    <Section id="fontes" title="Fontes oficiais e rascunhos assistidos" description="A rotina guarda mudanças nas páginas oficiais cadastradas. A IA apenas prepara rascunhos; nenhuma publicação é automática.">
      <form action={manage} className="space-y-4">
        <input type="hidden" name="action" value="source" />
        <div className="grid gap-4 md:grid-cols-3">
          <TextField scope="fonte" name="name" label="Nome da fonte" />
          <TextField scope="fonte" name="url" label="Página específica oficial HTTPS" type="url" />
          <Field label="Área" htmlFor="fonte-category">
            <Select id="fonte-category" name="category">
              {categories.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
        </div>
        <Button type="submit" variant="secondary">Cadastrar fonte</Button>
      </form>
      {sources.length ? (
        <ul className="divide-y divide-border border-t border-border">
          {sources.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1 basis-64">
                <h3 className="font-semibold">{s.name}</h3>
                <p className="break-all text-xs text-muted">
                  {s.url} · {s.last_checked_at ? formatDateTime(new Date(s.last_checked_at)) : "Ainda não consultada"}
                  {s.last_error ? ` · ${s.last_error}` : ""}
                </p>
              </div>
              <form action={manage}>
                <input name="action" type="hidden" value="capture" />
                <input name="id" type="hidden" value={s.id} />
                <Button type="submit" size="sm" variant="secondary">Consultar agora</Button>
              </form>
            </li>
          ))}
        </ul>
      ) : <p className="text-center text-muted">Nenhuma fonte cadastrada.</p>}
      {snapshots.map((s) => (
        <details key={s.id} className="border-t border-border pt-3">
          <summary className="cursor-pointer font-medium">{s.name} · Texto capturado</summary>
          <p className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap break-words leading-6">{s.body}</p>
          <form action={manage} className="mt-3 space-y-3 sm:max-w-md">
            <input name="action" type="hidden" value="generate" />
            <input name="id" type="hidden" value={s.id} />
            <TextField scope={s.id} name="source_date" label="Data de publicação do documento oficial (confira na fonte)" type="date" />
            <Button type="submit">Gerar rascunho com IA</Button>
          </form>
        </details>
      ))}
    </Section>
  );
}
