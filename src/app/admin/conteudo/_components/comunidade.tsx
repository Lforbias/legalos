import { moderationSignals } from "@/lib/admin/wave11";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { manage } from "../actions";
import { Section, TextField } from "./shared";

export type QueueItem = { id: string; body: string; title: string; kind: string; status: string };
export type Report = { id: string; target_id: string; reason: string; created_at: Date };
export type Member = { id: string; name: string; email: string; origin: string; marketing: boolean; invited: boolean; blocked: boolean; converted_at: Date | null };

export function ModerationQueue({ queue }: { queue: QueueItem[] }) {
  return (
    <Section id="moderacao" title="Fila de moderação">
      {!queue.length ? <p className="text-center text-muted">Nenhum conteúdo aguardando.</p> : (
        <ul className="divide-y divide-border">
          {[...queue].sort((a, b) => moderationSignals(b.title + " " + b.body).length - moderationSignals(a.title + " " + a.body).length).map((item) => (
            <li key={item.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <h3 className="font-semibold">{item.title} {moderationSignals(item.title + " " + item.body).map((s) => <Badge key={s} tone="warning">{s}</Badge>)}</h3>
              <p className="whitespace-pre-wrap break-words leading-6">{item.body}</p>
              <form action={manage} className="flex flex-wrap gap-2">
                <input type="hidden" name="action" value="moderate" />
                <input type="hidden" name="table" value={item.kind} />
                <input type="hidden" name="id" value={item.id} />
                <Button type="submit" size="sm" name="status" value="approved">Aprovar</Button>
                <Button type="submit" size="sm" variant="secondary" name="status" value="hidden">Remover</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function Reports({ reports }: { reports: Report[] }) {
  return (
    <Section id="denuncias" title="Denúncias">
      {!reports.length ? <p className="text-center text-muted">Nenhuma denúncia pendente.</p> : (
        <ul className="divide-y divide-border">
          {reports.map((r) => (
            <li key={r.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <p className="break-words">{r.reason}</p>
              <p className="break-all text-xs text-muted">Conteúdo: {r.target_id}</p>
              <form action={manage} className="flex flex-wrap gap-2">
                <input type="hidden" name="action" value="moderate" />
                <input type="hidden" name="id" value={r.target_id} />
                <Select name="table" aria-label="Tipo do conteúdo denunciado" className="w-full sm:w-48">
                  <option value="audience_questions">Pergunta</option>
                  <option value="audience_replies">Resposta</option>
                  <option value="audience_comments">Comentário</option>
                </Select>
                <Button type="submit" variant="secondary" name="status" value="hidden">Remover conteúdo</Button>
              </form>
              <form action={manage}>
                <input type="hidden" name="action" value="resolve" />
                <input type="hidden" name="id" value={r.id} />
                <Button type="submit" size="sm" variant="secondary">Marcar denúncia como resolvida</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function Members({ members }: { members: Member[] }) {
  return (
    <Section id="convites" title="Convidar para o piloto">
      <form action={manage} className="space-y-3 sm:max-w-md">
        <input type="hidden" name="action" value="invite" />
        <TextField scope="convite" name="email" label="E-mail do convidado" type="email" />
        <Button type="submit" variant="secondary">Autorizar este e-mail</Button>
        <p className="text-xs text-muted">Não envia convite automaticamente. Compartilhe o link da comunidade com a pessoa autorizada.</p>
      </form>
      <h3 className="border-t border-border pt-4 font-semibold">Membros recentes</h3>
      {!members.length ? <p className="text-center text-muted">Nenhum membro ainda.</p> : (
        <ul className="divide-y divide-border">
          {members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <p className="min-w-0 break-words">
                {m.name} · {m.email}
                <br />
                <span className="text-xs text-muted">
                  {m.origin} · {m.invited ? "Convidado" : "Sem convite"} · {m.marketing ? "Novidades aceitas" : "Sem marketing"}
                  {m.converted_at ? " · Pediu demonstração" : ""}
                </span>
              </p>
              {!m.blocked ? (
                <form action={manage}>
                  <input type="hidden" name="action" value="block" />
                  <input type="hidden" name="id" value={m.id} />
                  <Button type="submit" size="sm" variant="secondary">Bloquear conta</Button>
                </form>
              ) : <Badge tone="danger">Bloqueado</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
