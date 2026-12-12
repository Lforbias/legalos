"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { useRun } from "@/modules/kanban/use-run";
import { importItauStatementAction, saveItauStatementConfigAction, testItauStatementAction } from "./itau-statement-actions";

export type ItauStatementStatusView = {
  configured: boolean;
  clientIdHint: string | null;
  agency: string;
  account: string;
  financeAccountId: string | null;
  hasCert: boolean;
  certSubject: string | null;
  certNotAfter: string | null;
  usePixCert: boolean;
  pixCertAvailable: boolean;
  pixCertSubject: string | null;
  tokenUrl: string | null;
  apiUrl: string | null;
  autoImport: boolean;
  lastImportAt: string | null;
  lastError: string | null;
  defaults: { token: string; api: string };
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—");

export function ItauStatementConfigPanel({ status, accounts, reconciliationOn }: { status: ItauStatementStatusView; accounts: { id: string; name: string }[]; reconciliationOn: boolean }) {
  const { run, pending, error, done } = useRun();
  const [usePix, setUsePix] = React.useState(status.usePixCert);
  return (
    <div className="space-y-4">
      <Alert tone="info">
        O extrato do Itaú usa credenciais próprias (o client_id do extrato, diferente do Pix). O sistema só LÊ o extrato: as linhas entram na conciliação bancária como pendentes e nenhuma baixa é feita sem alguém confirmar. Os segredos e o certificado ficam cifrados e nunca são mostrados de volta.
      </Alert>
      {!reconciliationOn ? <Alert tone="warning">A conciliação bancária está desligada neste servidor. Dá para configurar e testar, mas a importação só funciona com ela ligada.</Alert> : null}
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fd = new FormData(form);
          run(() => saveItauStatementConfigAction(fd), "Extrato configurado. Teste a conexão.", () => {
            for (const n of ["clientId", "clientSecret", "cert", "key"]) { const el = form.elements.namedItem(n); if (el instanceof HTMLInputElement) el.value = ""; }
          });
        }}
      >
        <Field label={status.configured ? `client_id do extrato (atual ${status.clientIdHint ?? "—"}; em branco mantém)` : "client_id do extrato"} htmlFor="ie-cid"><Input id="ie-cid" name="clientId" autoComplete="off" required={!status.configured} /></Field>
        <Field label={status.configured ? "client_secret (em branco mantém)" : "client_secret do extrato"} htmlFor="ie-cs"><Input id="ie-cs" name="clientSecret" type="password" autoComplete="new-password" required={!status.configured} /></Field>
        <Field label="Agência" htmlFor="ie-ag"><Input id="ie-ag" name="agency" inputMode="numeric" maxLength={4} defaultValue={status.agency} required /></Field>
        <Field label="Conta com dígito" htmlFor="ie-cc" hint="Só números, como no Itaú (ex.: 01234567)."><Input id="ie-cc" name="account" inputMode="numeric" maxLength={8} defaultValue={status.account} required /></Field>
        <Field label="Conta do sistema que recebe as linhas" htmlFor="ie-fa">
          <Select id="ie-fa" name="financeAccountId" defaultValue={status.financeAccountId ?? ""} required><option value="" disabled>Escolha</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
        </Field>
        <div className="space-y-2 text-sm">
          {status.pixCertAvailable ? (
            <label className="flex items-center gap-2"><input type="checkbox" name="usePixCert" checked={usePix} onChange={(e) => setUsePix(e.target.checked)} /> Usar o certificado do Pix Itaú{status.pixCertSubject ? ` (${status.pixCertSubject})` : ""}</label>
          ) : null}
          <label className="flex items-center gap-2"><input type="checkbox" name="autoImport" defaultChecked={status.autoImport} /> Importar sozinho a cada 6 horas (últimos 3 dias)</label>
        </div>
        {!usePix ? (
          <>
            <Field label={status.hasCert ? "Novo certificado .crt (em branco mantém)" : "Certificado do extrato (.crt, PEM)"} htmlFor="ie-crt" hint={status.certSubject ? `Atual: ${status.certSubject} · válido até ${fmt(status.certNotAfter)}` : "O Itaú emite um certificado por client_id."}>
              <Input id="ie-crt" name="cert" type="file" accept=".crt,.pem,.cer" />
            </Field>
            <Field label={status.hasCert ? "Nova chave .key (em branco mantém)" : "Chave privada (.key, PEM)"} htmlFor="ie-key"><Input id="ie-key" name="key" type="file" accept=".key,.pem" /></Field>
          </>
        ) : null}
        <details className="text-sm sm:col-span-2">
          <summary className="cursor-pointer text-muted">Avançado: endereços da API</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field label="URL do token" htmlFor="ie-tu" hint={`Padrão: ${status.defaults.token}`}><Input id="ie-tu" name="tokenUrl" defaultValue={status.tokenUrl ?? ""} placeholder={status.defaults.token} /></Field>
            <Field label="URL base do extrato" htmlFor="ie-au" hint={`Padrão: ${status.defaults.api}`}><Input id="ie-au" name="apiUrl" defaultValue={status.apiUrl ?? ""} placeholder={status.defaults.api} /></Field>
          </div>
        </details>
        <div className="sm:col-span-2"><Button type="submit" loading={pending}>Salvar extrato</Button></div>
      </form>
      {status.configured ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm">
          <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => testItauStatementAction(), "Conexão com o extrato do Itaú funcionando.")}>Testar conexão</Button>
          <span className="text-xs text-muted">Última importação: {fmt(status.lastImportAt)}</span>
          {status.lastError ? <p className="w-full text-xs text-danger">Último erro: {status.lastError}</p> : null}
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
    </div>
  );
}

/** Na conciliação: importa o extrato do Itaú de um período e abre a importação criada. */
export function ItauStatementImport({ today, lastImportAt }: { today: string; lastImportAt: string | null }) {
  const router = useRouter();
  const { run, pending, error, done } = useRun();
  const [msg, setMsg] = React.useState<string | null>(null);
  const weekAgo = new Date(Date.parse(`${today}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setMsg(null);
        run(() => importItauStatementAction(fd), undefined, (r) => {
          if (!r) return;
          if (r.id) router.push(`/financeiro/conciliacao?importacao=${r.id}`);
          else setMsg(r.duplicates ? `Nada novo: as ${r.duplicates} linhas do período já estavam importadas.` : "O Itaú não tem lançamentos nesse período.");
        });
      }}
    >
      <Field label="De" htmlFor="is-start"><Input id="is-start" name="start" type="date" defaultValue={weekAgo} max={today} required /></Field>
      <Field label="Até" htmlFor="is-end"><Input id="is-end" name="end" type="date" defaultValue={today} max={today} required /></Field>
      <Button type="submit" loading={pending}>Importar do Itaú</Button>
      <p className="w-full text-xs text-muted">Até 31 dias por vez. Linhas já importadas não se repetem. Última importação: {fmt(lastImportAt)}.</p>
      {error ? <div className="w-full"><Alert tone="error">{error}</Alert></div> : null}
      {msg ?? done ? <div className="w-full"><Alert tone="success">{msg ?? done}</Alert></div> : null}
    </form>
  );
}
