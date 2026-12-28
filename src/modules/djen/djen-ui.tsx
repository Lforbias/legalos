"use client";

import { useConfirm } from "@/components/ui/confirm-action";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { createMonitorAction, deleteMonitorAction, monitorAllClientsAction, setMonitorEnabledAction, setMonitorRecipientsAction, syncDjenAction, updateMonitorSettingsAction } from "./actions";
import type { MonitorView } from "./view";
import { plural } from "@/lib/format/plural";

export type { MonitorView } from "./view";
export type RecipientOptions = { members: { id: string; name: string }[]; teams: { id: string; name: string }[] };
type Person = { id: string; name: string };

const splitList = (v: string) => v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

function identity(m: MonitorView) {
  if (m.kind === "NAME") return `Nome (${m.personType === "PJ" ? "pessoa jurídica" : "pessoa física"}): ${m.searchTerm}`;
  if (m.kind === "DOCUMENT") return `${m.personType === "PJ" ? "CNPJ" : "CPF"} ${m.searchTerm}`;
  return `OAB ${m.oabUf} ${m.oabNumber}`;
}

function summary(m: MonitorView, people: Person[]) {
  const names = new Map(people.map((p) => [p.id, p.name]));
  const out: string[] = [m.courts.length ? `Tribunais: ${m.courts.join(", ")}` : "Todos os tribunais"];
  if (m.requireTerms.length) out.push(`exige: ${m.requireTerms.join(", ")}`);
  if (m.excludeTerms.length) out.push(`ignora: ${m.excludeTerms.join(", ")}`);
  out.push(m.recipientIds.length ? `avisa ${m.recipientIds.map((id) => names.get(id) ?? "membro").join(", ")}` : "ninguém recebe aviso");
  if (m.autoDiscardDuplicates) out.push("descarta duplicadas");
  return out.join(" · ");
}

function MonitorSettings({ m, people, onDone }: { m: MonitorView; people: Person[]; onDone: (msg: { tone: "success" | "error"; text: string }) => void }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [courts, setCourts] = React.useState(m.courts.join(", "));
  const [req, setReq] = React.useState(m.requireTerms.join(", "));
  const [exc, setExc] = React.useState(m.excludeTerms.join(", "));
  const [rcv, setRcv] = React.useState<string[]>(m.recipientIds);
  const [dup, setDup] = React.useState(m.autoDiscardDuplicates);
  const textSearch = m.kind !== "OAB";
  return (
    <div className="mt-3 space-y-3 rounded-md bg-slate-50 p-3">
      <Field label="Abrangência: tribunais (siglas separadas por vírgula; vazio = todos)" htmlFor={`courts-${m.id}`}>
        <Input id={`courts-${m.id}`} placeholder="Ex.: TJSP, TRT2, TRF3" value={courts} onChange={(e) => setCourts(e.target.value)} />
      </Field>
      <Field label={textSearch ? "Contra homônimos: só aceitar se o texto também tiver (todas)" : "Só aceitar se o texto também tiver (todas)"} htmlFor={`req-${m.id}`}>
        <Input id={`req-${m.id}`} placeholder={textSearch ? "Ex.: nome da mãe, cidade, CPF" : "Opcional"} value={req} onChange={(e) => setReq(e.target.value)} />
      </Field>
      <Field label="Ignorar se o texto tiver (qualquer uma)" htmlFor={`exc-${m.id}`}>
        <Input id={`exc-${m.id}`} placeholder="Ex.: nome de um homônimo, outra cidade" value={exc} onChange={(e) => setExc(e.target.value)} />
      </Field>
      <fieldset>
        <legend className="text-xs text-muted">Quem recebe aviso das publicações novas</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {people.map((p) => (
            <label key={p.id} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={rcv.includes(p.id)} onChange={(e) => setRcv((v) => (e.target.checked ? [...v, p.id] : v.filter((x) => x !== p.id)))} />
              {p.name}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={dup} onChange={(e) => setDup(e.target.checked)} />
        <span>Descartar automaticamente publicações duplicadas (mesmo texto de outra já capturada). Elas continuam na aba “Descartadas”.</span>
      </label>
      <Button
        loading={pending}
        onClick={() =>
          start(async () => {
            const r = await updateMonitorSettingsAction(m.id, { courts: splitList(courts), requireTerms: splitList(req), excludeTerms: splitList(exc), recipientIds: rcv, autoDiscardDuplicates: dup });
            onDone(r.ok ? { tone: "success", text: "Configuração salva. Vale para as próximas verificações." } : { tone: "error", text: Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível salvar." });
            router.refresh();
          })
        }
      >
        Salvar configuração
      </Button>
    </div>
  );
}

export function MonitorList({ items, recipients, people = [] }: { items: MonitorView[]; recipients?: RecipientOptions; people?: Person[] }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  if (!items.length) return <p className="text-sm text-muted">Nenhum monitoramento cadastrado.</p>;
  return (
    <div className="space-y-3">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {items.map((m) => (
        <div key={m.id} className="rounded-md border border-slate-200 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-medium">{m.label}</div>
              <div className="text-xs text-muted">{identity(m)}</div>
            </div>
            {m.enabled ? <Badge tone="success">Ativo</Badge> : <Badge tone="warning">Desligado</Badge>}
          </div>
          <p className="mt-1 text-xs text-muted">{summary(m, people)}</p>
          {m.lastSyncAt ? (
            <p className="mt-2 text-xs text-muted">
              Última verificação: {new Date(m.lastSyncAt).toLocaleString("pt-BR")} — {m.lastStatus === "OK" ? "ok" : m.lastStatus === "PARTIAL" ? "parcial" : "falhou"}
              {m.lastMessage ? `: ${m.lastMessage}` : ""}
            </p>
          ) : null}
          {recipients ? <div className="mt-2 max-w-sm">
            <label htmlFor={`rcv-${m.id}`} className="text-xs text-muted">Distribuir as publicações novas para</label>
            <Select
              id={`rcv-${m.id}`}
              value={m.defaultAssigneeId ? `u:${m.defaultAssigneeId}` : m.defaultTeamId ? `t:${m.defaultTeamId}` : ""}
              onChange={(e) =>
                start(async () => {
                  const r = await setMonitorRecipientsAction(m.id, e.target.value);
                  setMsg(r.ok ? { tone: "success", text: "Destino das publicações atualizado." } : { tone: "error", text: Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível alterar." });
                  router.refresh();
                })
              }
            >
              <option value="">Ninguém (ficam na Entrada)</option>
              <optgroup label="Membros">
                {recipients.members.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.name}</option>)}
              </optgroup>
              {recipients.teams.length ? (
                <optgroup label="Equipes">
                  {recipients.teams.map((t) => <option key={t.id} value={`t:${t.id}`}>Equipe {t.name}</option>)}
                </optgroup>
              ) : null}
            </Select>
          </div> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              loading={pending}
              onClick={() =>
                start(async () => {
                  const r = await syncDjenAction(m.id);
                  if (!r.ok || !r.data) setMsg({ tone: "error", text: r.message ?? "Não foi possível consultar o DJEN." });
                  else setMsg({ tone: r.data.complete ? "success" : "error", text: `${r.data.complete ? "" : "Leitura incompleta (veja o motivo abaixo). "}${r.data.found} ${plural(r.data.found, "publicação", "publicações")} de ${r.data.from} a ${r.data.to}: ${r.data.imported} ${plural(r.data.imported, "nova", "novas")} em Publicações, ${r.data.alreadyKnown} já conhecida(s)${r.data.filtered ? `, ${r.data.filtered} fora dos filtros` : ""}${r.data.cancelled ? `, ${r.data.cancelled} ${plural(r.data.cancelled, "cancelada ignorada", "canceladas ignoradas")}` : ""}.` });
                  router.refresh();
                })
              }
            >
              Verificar agora
            </Button>
            <Button variant="secondary" aria-expanded={openId === m.id} onClick={() => setOpenId((v) => (v === m.id ? null : m.id))}>
              Configurar
            </Button>
            <Button
              variant="secondary"
              loading={pending}
              onClick={() =>
                start(async () => {
                  const r = await setMonitorEnabledAction(m.id, !m.enabled);
                  setMsg(r.ok ? null : { tone: "error", text: r.message ?? "Não foi possível alterar." });
                  router.refresh();
                })
              }
            >
              {m.enabled ? "Desligar" : "Ligar"}
            </Button>
            <Button
              variant="danger"
              loading={pending}
              onClick={async () => {
                if (!(await confirm.ask("Remover este monitoramento?", "Remover monitoramento", "As publicações já capturadas continuam no histórico do escritório."))) return;
                start(async () => {
                  const r = await deleteMonitorAction(m.id);
                  setMsg(r.ok ? null : { tone: "error", text: r.message ?? "Não foi possível remover (exige 2FA ativo)." });
                  router.refresh();
                });
              }}
            >
              Remover
            </Button>
          </div>
          {openId === m.id ? <MonitorSettings m={m} people={people} onDone={(x) => { setMsg(x); if (x.tone === "success") setOpenId(null); }} /> : null}
        </div>
      ))}
      {confirm.dialog}
    </div>
  );
}

type Kind = "OAB" | "NAME" | "DOCUMENT";
const KIND_LABEL: Record<Kind, string> = { OAB: "OAB", NAME: "Nome", DOCUMENT: "CPF/CNPJ" };

/** "Seu cliente foi processado": vigia no Diário o nome de cada cliente ativo, uma vez por dia. */
export function MonitorClientsButton() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-info-bg p-3" data-testid="monitor-clients">
      <p className="font-medium">Seu cliente foi processado?</p>
      <p className="text-xs text-muted">Vigia no Diário o nome de cada cliente ativo (uma vez por dia). Se aparecer um processo que o escritório ainda não acompanha, você recebe o aviso “possível processo novo” e a publicação ganha a etiqueta <em>cliente: processo novo</em> na Central. Confira sempre: pode ser homônimo.</p>
      <Button size="sm" loading={pending} onClick={() => start(async () => {
        const r = await monitorAllClientsAction();
        if (!r.ok) { setMsg({ tone: "error", text: r.message ?? "Não foi possível." }); return; }
        const d = r.data!;
        setMsg({ tone: "success", text: `${d.created} ${plural(d.created, "cliente", "clientes")} ${plural(d.created, "passou a ser monitorado", "passaram a ser monitorados")}; ${d.already} já estavam.${d.skipped.length ? ` Ficaram de fora ${d.skipped.length}: ${d.skipped.slice(0, 5).map((x) => `${x.name} (${x.reason})`).join("; ")}${d.skipped.length > 5 ? "…" : ""}` : ""}` });
        router.refresh();
      })}>Monitorar todos os clientes</Button>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}

export function MonitorForm({ ufs }: { ufs: string[] }) {
  const router = useRouter();
  const [kind, setKind] = React.useState<Kind>("OAB");
  const [f, setF] = React.useState({ label: "", oabNumber: "", oabUf: "BA", term: "", personType: "PF" as "PF" | "PJ" });
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState(false);
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {ok ? <Alert tone="success">Monitoramento cadastrado. Use “Verificar agora” para buscar os últimos 7 dias; depois a verificação é automática.</Alert> : null}
      <div role="radiogroup" aria-label="Monitorar por" className="flex flex-wrap gap-2">
        {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
          <Button key={k} role="radio" aria-checked={kind === k} variant={kind === k ? "primary" : "secondary"} onClick={() => { setKind(k); setError(null); }}>
            Por {KIND_LABEL[k]}
          </Button>
        ))}
      </div>
      {kind === "NAME" ? <p className="text-xs text-muted">A busca é pela frase exata no texto da publicação. Nomes comuns trazem homônimos: depois de cadastrar, use “Configurar” para exigir ou ignorar palavras.</p> : null}
      {kind === "DOCUMENT" ? <p className="text-xs text-muted">Procura o CPF/CNPJ no texto, no formato com pontos e traço (como costuma ser publicado). Publicações que trazem o número sem pontuação não são encontradas.</p> : null}
      <Field label={kind === "OAB" ? "Nome (quem é o advogado)" : "Apelido do monitoramento"} htmlFor="djen-label">
        <Input id="djen-label" value={f.label} onChange={(e) => setF((p) => ({ ...p, label: e.target.value }))} />
      </Field>
      {kind === "OAB" ? (
        <>
          <Field label="Número da OAB" htmlFor="djen-oab">
            <Input id="djen-oab" inputMode="numeric" value={f.oabNumber} onChange={(e) => setF((p) => ({ ...p, oabNumber: e.target.value }))} />
          </Field>
          <Field label="Seccional (UF)" htmlFor="djen-uf">
            <Select id="djen-uf" value={f.oabUf} onChange={(e) => setF((p) => ({ ...p, oabUf: e.target.value }))}>
              {ufs.map((u) => <option key={u} value={u}>{u}</option>)}
            </Select>
          </Field>
        </>
      ) : kind === "NAME" ? (
        <>
          <Field label="Nome completo, como aparece nas publicações" htmlFor="djen-term">
            <Input id="djen-term" value={f.term} onChange={(e) => setF((p) => ({ ...p, term: e.target.value }))} />
          </Field>
          <Field label="Tipo" htmlFor="djen-pt">
            <Select id="djen-pt" value={f.personType} onChange={(e) => setF((p) => ({ ...p, personType: e.target.value === "PJ" ? "PJ" : "PF" }))}>
              <option value="PF">Pessoa física</option>
              <option value="PJ">Pessoa jurídica</option>
            </Select>
          </Field>
        </>
      ) : (
        <Field label="CPF ou CNPJ" htmlFor="djen-doc">
          <Input id="djen-doc" inputMode="numeric" value={f.term} onChange={(e) => setF((p) => ({ ...p, term: e.target.value }))} />
        </Field>
      )}
      <Button
        loading={pending}
        onClick={() =>
          start(async () => {
            setOk(false);
            const input = kind === "OAB" ? { kind, label: f.label, oabNumber: f.oabNumber, oabUf: f.oabUf } : kind === "NAME" ? { kind, label: f.label, term: f.term, personType: f.personType } : { kind, label: f.label, term: f.term };
            const r = await createMonitorAction(input);
            if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível cadastrar.");
            setError(null);
            setOk(true);
            setF((p) => ({ ...p, label: "", oabNumber: "", term: "" }));
            router.refresh();
          })
        }
      >
        Monitorar
      </Button>
    </div>
  );
}
