"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/form";
import { HISTORY_CSV_MAX_BYTES, HISTORY_CSV_TEMPLATE } from "@/lib/whatsapp/history-csv-template";
import type { HistoryImportReport } from "@/server/services/whatsapp-history-import.service";
import { plural } from "@/lib/format/plural";

type NumberOption = { id: string; label: string; phone: string | null; provider: "QR" | "META" };
type Entry = { file: File; report: HistoryImportReport | null; error: string | null; done: boolean };

const fmt = (n: number) => n.toLocaleString("pt-BR");
const MAX_FILES = 20;

/** Contatos antes das mensagens: a conversa nasce com a data de cadastro e as etiquetas do ChatGuru. */
const ORDER: Record<string, number> = { chatguru_chats: 0, chatguru_chats_adicionados: 1, chatguru_mensagens: 2, legalos: 2, chatguru_anotacoes: 3 };

/** Importação manual de conversas por CSV (modelo do LegalOS ou relatórios do ChatGuru): confere primeiro, depois grava. */
export function HistoryCsvImport({ numbers }: { numbers: NumberOption[] }) {
  const router = useRouter();
  const [accountId, setAccountId] = React.useState(numbers[0]?.id ?? "");
  const [entries, setEntries] = React.useState<Entry[]>([]);
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<"simular" | "importar" | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const templateHref = React.useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(`﻿${HISTORY_CSV_TEMPLATE}\r\n`)}`, []);

  async function post(file: File, mode: "simular" | "importar"): Promise<{ report: HistoryImportReport | null; error: string | null }> {
    try {
      const res = await fetch(`/api/whatsapp/history-import?modo=${mode}&conta=${encodeURIComponent(accountId)}`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: file });
      const data = (await res.json().catch(() => null)) as (HistoryImportReport & { error?: string }) | null;
      if (!res.ok || !data) return { report: null, error: data?.error ?? "Não foi possível ler o arquivo." };
      return { report: data, error: null };
    } catch {
      return { report: null, error: "Falha de conexão. Tente de novo." };
    }
  }

  async function run(mode: "simular" | "importar") {
    if (!entries.length || !accountId) return;
    setPending(mode);
    setErr(null);
    const list = mode === "importar"
      ? [...entries].filter((e) => e.report && !e.report.notImported && !e.done).sort((a, b) => (ORDER[a.report!.format] ?? 9) - (ORDER[b.report!.format] ?? 9))
      : entries;
    for (const e of list) {
      const r = await post(e.file, mode);
      setEntries((cur) => cur.map((x) => (x.file === e.file ? { ...x, report: r.report ?? x.report, error: r.error, done: mode === "importar" && !!r.report } : x)));
    }
    setPending(null);
    if (mode === "importar") router.refresh();
  }

  const checked = entries.length > 0 && entries.every((e) => e.report || e.error);
  const toImport = entries.filter((e) => e.report?.dryRun && !e.report.notImported && !e.done);
  const anything = toImport.some((e) => e.report!.messages.new + e.report!.notes.new + e.report!.newConversations + e.report!.labelLinks > 0);

  return (
    <div className="space-y-4 text-sm" data-testid="history-csv-import">
      <p>
        Além da importação automática feita quando o QR-Code é lido, você pode trazer conversas, contatos, etiquetas e anotações por planilha:
        os relatórios exportados do <strong>ChatGuru</strong> ou o modelo do LegalOS. Tudo entra como histórico: conversas novas aparecem em{" "}
        <strong>Encerradas</strong>, nada é enviado ao cliente e nenhuma automação é disparada. Importar o mesmo arquivo de novo não duplica nada.
      </p>
      <div className="grid gap-3 rounded-lg border border-border bg-surface-2/40 p-3 text-xs leading-5 sm:grid-cols-2">
        <div>
          <p className="font-medium">Do ChatGuru (Relatórios → exportar CSV)</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted">
            <li><strong>Chats</strong>: contatos e etiquetas</li>
            <li><strong>Chats Adicionados</strong>: conversas iniciadas, no número do escritório que as iniciou</li>
            <li><strong>Mensagens</strong>: o que a equipe enviou, com o autor</li>
            <li><strong>Anotações Internas</strong>: viram notas internas da conversa</li>
            <li>Diálogos e Acessos são reconhecidos, mas não têm equivalente no WhatsApp</li>
          </ul>
          <p className="mt-1 text-muted">Áudios, imagens e documentos entram como registro: os links do ChatGuru expiram em minutos e não trazem o arquivo. Grupos não são importados.</p>
        </div>
        <div>
          <p className="font-medium">Modelo do LegalOS</p>
          <p className="text-muted">
            Colunas telefone; nome; data; direcao (recebida/enviada); mensagem e, opcional, numero_escritorio. Até 20 mil linhas e 10 MB por arquivo.
          </p>
          <a className="mt-1 inline-block underline" href={templateHref} download="modelo-historico-whatsapp.csv">Baixar modelo</a>
          <p className="mt-2 text-muted">
            Quando o arquivo informa o número do escritório, cada conversa vai para o número cadastrado correspondente; as de números que não estão no
            LegalOS são descartadas.
          </p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Número que recebe o histórico" htmlFor="hist-account" hint="Usado quando o arquivo não diz o número do escritório.">
          <Select id="hist-account" value={accountId} onChange={(e) => { setAccountId(e.target.value); setEntries((cur) => cur.map((x) => ({ ...x, report: null, error: null, done: false }))); }}>
            {numbers.map((n) => <option key={n.id} value={n.id}>{n.label}{n.phone ? ` · +${n.phone}` : ""}{n.provider === "QR" ? " (QR-Code)" : " (API oficial)"}</option>)}
          </Select>
        </Field>
        <Field label="Arquivos CSV" htmlFor="hist-file" hint="Pode escolher vários de uma vez.">
          <input
            ref={inputRef}
            id="hist-file"
            type="file"
            multiple
            accept=".csv,text/csv"
            className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-surface-2 file:px-3 file:py-2 file:text-sm"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              const big = files.find((f) => f.size > HISTORY_CSV_MAX_BYTES);
              if (files.length > MAX_FILES) setErr(`Escolha até ${MAX_FILES} arquivos por vez.`);
              else if (big) setErr(`"${big.name}" passa de 10 MB. Exporte um período menor.`);
              else setErr(null);
              setEntries(files.length > MAX_FILES || big ? [] : files.map((file) => ({ file, report: null, error: null, done: false })));
            }}
          />
        </Field>
      </div>
      {err ? <Alert tone="error">{err}</Alert> : null}
      {entries.length ? (
        <ul className="space-y-3" data-testid="history-csv-files">
          {entries.map((e) => <FileReport key={`${e.file.name}-${e.file.lastModified}`} entry={e} />)}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!entries.length || !accountId || pending !== null} loading={pending === "simular"} onClick={() => void run("simular")}>
          Conferir {entries.length > 1 ? `${entries.length} arquivos` : "arquivo"}
        </Button>
        <Button disabled={!checked || !anything || pending !== null} loading={pending === "importar"} onClick={() => void run("importar")}>Importar</Button>
        {entries.length && entries.every((e) => e.done || e.report?.notImported || e.error) && entries.some((e) => e.done) ? (
          <Button variant="ghost" onClick={() => { setEntries([]); if (inputRef.current) inputRef.current.value = ""; }}>Importar outros arquivos</Button>
        ) : null}
      </div>
    </div>
  );
}

function FileReport({ entry }: { entry: Entry }) {
  const { file, report, error, done } = entry;
  const will = report?.dryRun;
  const parts: string[] = [];
  if (report && !report.notImported) {
    const m = report.messages, n = report.notes;
    if (m.new || m.existing) parts.push(`${fmt(m.new)} mensage${m.new === 1 ? "m" : "ns"}${will ? " a gravar" : " gravadas"}${m.existing ? ` (${fmt(m.existing)} já estavam no WhatsApp)` : ""}`);
    if (n.new || n.existing) parts.push(`${fmt(n.new)} anotaç${n.new === 1 ? "ão" : "ões"} interna${n.new === 1 ? "" : "s"}${n.existing ? ` (${fmt(n.existing)} já existiam)` : ""}`);
    if (report.contacts) parts.push(`${fmt(report.contacts)} ${plural(report.contacts, "contato", "contatos")}, ${fmt(report.newConversations)} ${plural(report.newConversations, "conversa nova", "conversas novas")}`);
    if (report.newLabels.length || report.labelLinks) parts.push(`${fmt(report.labelLinks)} ${plural(report.labelLinks, "etiqueta", "etiquetas")} em conversas${report.newLabels.length ? `, criando ${report.newLabels.map((l) => `“${l}”`).join(", ")}` : ""}`);
  }
  const skipped = report ? Object.entries(report.skipped) : [];
  return (
    <li className="space-y-2 rounded-lg border border-border p-3" data-testid="history-csv-report">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium break-all">{file.name}</span>
        <span className="text-xs text-muted">{report ? report.formatLabel : error ? "" : "Aguardando conferência"}{done ? " · importado" : ""}</span>
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {report?.notImported ? <Alert tone="info">{report.notImported}</Alert> : null}
      {report && !report.notImported ? (
        <Alert tone={done ? "success" : parts.length ? "info" : "warning"}>
          {parts.length ? <>{done ? "Importado: " : `${fmt(report.total)} linhas. `}{parts.join("; ")}.{will ? " Nada foi gravado ainda." : ""}</> : "Nada para importar neste arquivo."}
        </Alert>
      ) : null}
      {report?.unknownNumber ? (
        <Alert tone="warning">
          {fmt(report.unknownNumber)} {plural(report.unknownNumber, "linha", "linhas")} de números do escritório não cadastrados no LegalOS {report.dryRun ? "serão descartadas" : "foram descartadas"}: {report.unknownNumbers.map((n) => `+${n}`).join(", ")}.
        </Alert>
      ) : null}
      {report?.unmatchedAuthors.length ? (
        <p className="text-xs text-muted">Sem usuário no LegalOS com esse nome (o nome fica no texto): {report.unmatchedAuthors.join(", ")}.</p>
      ) : null}
      {skipped.length ? (
        <ul className="list-disc pl-5 text-xs text-muted">{skipped.map(([reason, n]) => <li key={reason}>{reason}: {fmt(n)} — não importadas</li>)}</ul>
      ) : null}
      {report?.errorCount ? (
        <div className="rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs">
          <p className="font-medium text-warning">{fmt(report.errorCount)} {plural(report.errorCount, "linha", "linhas")} com problema{report.dryRun ? " não serão importadas" : " foram ignoradas"}:</p>
          <ul className="mt-1 max-h-40 list-disc space-y-0.5 overflow-auto pl-5">{report.errors.map((e, i) => <li key={i}>Linha {e.line}: {e.message}</li>)}</ul>
          {report.errorCount > report.errors.length ? <p className="mt-1 text-muted">… e mais {fmt(report.errorCount - report.errors.length)}.</p> : null}
        </div>
      ) : null}
    </li>
  );
}
