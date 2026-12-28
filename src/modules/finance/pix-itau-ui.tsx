"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { useRun } from "@/modules/kanban/use-run";
import { cancelPixChargeAction, checkPixChargeAction, createBolecodeAction, createPixChargeAction, setItauPixExpirationAction, saveBolecodeConfigAction, setBolecodeEnabledAction, testBolecodeAction, registerItauPixWebhookAction, saveItauPixConfigAction, setItauPixEnabledAction, testItauPixAction } from "./pix-itau-actions";

export type ItauPixStatusView = {
  configured: boolean;
  enabled: boolean;
  sandbox: boolean;
  accountId: string | null;
  pixKey: string;
  hasCert: boolean;
  certSubject: string | null;
  certNotAfter: string | null;
  clientIdHint: string | null;
  tokenUrl: string | null;
  apiUrl: string | null;
  cobExpirationS: number;
  webhookUrl: string | null;
  webhookRegisteredAt: string | null;
  webhookLastAt: string | null;
  defaults: { prod: { token: string; api: string }; sandbox: { token: string; api: string } };
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—");

export function ItauPixConfigPanel({ status, accounts }: { status: ItauPixStatusView; accounts: { id: string; name: string }[] }) {
  const { run, pending, error, done } = useRun();
  const [sandbox, setSandbox] = React.useState(status.sandbox);
  const urls = sandbox ? status.defaults.sandbox : status.defaults.prod;
  return (
    <div className="space-y-4">
      <Alert tone="info">
        Use as credenciais da API Pix do Itaú do escritório (Portal do Desenvolvedor Itaú). Comece pelo ambiente de teste (sandbox). Os segredos e o certificado são cifrados no cofre do sistema e nunca são mostrados de volta. O sistema não envia o Pix ao cliente sozinho: quem gera copia e envia.
      </Alert>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fd = new FormData(form);
          run(() => saveItauPixConfigAction(fd), "Configuração salva. Teste a conexão, registre o webhook e depois ligue.", () => {
            for (const n of ["clientId", "clientSecret", "cert", "key"]) { const el = form.elements.namedItem(n); if (el instanceof HTMLInputElement) el.value = ""; }
          });
        }}
      >
        <Field label={status.configured ? `client_id (atual ${status.clientIdHint ?? "—"}; em branco mantém)` : "client_id"} htmlFor="ip-cid"><Input id="ip-cid" name="clientId" autoComplete="off" required={!status.configured} /></Field>
        <Field label={status.configured ? "client_secret (em branco mantém)" : "client_secret"} htmlFor="ip-cs"><Input id="ip-cs" name="clientSecret" type="password" autoComplete="new-password" required={!status.configured} /></Field>
        <Field label={status.hasCert ? "Novo certificado .crt (em branco mantém)" : "Certificado do Itaú (.crt, PEM)"} htmlFor="ip-crt" hint={status.certSubject ? `Atual: ${status.certSubject} · válido até ${fmt(status.certNotAfter)}` : sandbox ? "Opcional no sandbox." : "Obrigatório em produção."}>
          <Input id="ip-crt" name="cert" type="file" accept=".crt,.pem,.cer" />
        </Field>
        <Field label={status.hasCert ? "Nova chave privada .key (em branco mantém)" : "Chave privada (.key, PEM)"} htmlFor="ip-key"><Input id="ip-key" name="key" type="file" accept=".key,.pem" /></Field>
        <Field label="Chave Pix que recebe (do escritório, no Itaú)" htmlFor="ip-pk" hint="CNPJ só com números, e-mail, celular +55… ou chave aleatória."><Input id="ip-pk" name="pixKey" defaultValue={status.pixKey} required autoComplete="off" /></Field>
        <Field label="Conta onde os recebimentos serão baixados" htmlFor="ip-acc">
          <Select id="ip-acc" name="accountId" defaultValue={status.accountId ?? ""} required><option value="" disabled>Escolha</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
        </Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="sandbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} /> Ambiente de teste (sandbox)</label>
        <details className="text-sm sm:col-span-2">
          <summary className="cursor-pointer text-muted">Avançado: endereços da API (só mude se o portal do Itaú indicar outro)</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field label="URL do token" htmlFor="ip-tu" hint={`Padrão: ${urls.token}`}><Input id="ip-tu" name="tokenUrl" defaultValue={status.tokenUrl ?? ""} placeholder={urls.token} /></Field>
            <Field label="URL base da API Pix" htmlFor="ip-au" hint={`Padrão: ${urls.api}`}><Input id="ip-au" name="apiUrl" defaultValue={status.apiUrl ?? ""} placeholder={urls.api} /></Field>
          </div>
        </details>
        <div className="sm:col-span-2"><Button type="submit" loading={pending}>Salvar</Button></div>
      </form>
      {status.configured ? (
        <div className="space-y-3 rounded-lg border border-border p-3 text-sm">
          <p className="break-all">Webhook do escritório: <code>{status.webhookUrl}</code> <span className="text-xs text-muted">(o Itaú acrescenta /pix ao chamar)</span></p>
          <p className="text-xs text-muted">Registrado no Itaú em: {fmt(status.webhookRegisteredAt)} · último aviso recebido: {fmt(status.webhookLastAt)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => testItauPixAction(), "Conexão com o Itaú funcionando.")}>Testar conexão</Button>
            <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => registerItauPixWebhookAction(), "Webhook registrado no Itaú para a chave Pix.")}>Registrar webhook no Itaú</Button>
            <Badge tone={status.enabled ? "success" : "neutral"}>{status.enabled ? "Pix Itaú ligado" : "Pix Itaú desligado"}</Badge>
            <Button size="sm" variant={status.enabled ? "ghost" : "primary"} loading={pending} onClick={() => run(() => setItauPixEnabledAction(!status.enabled))}>{status.enabled ? "Desligar" : "Ligar"}</Button>
          </div>
          <PixExpirationForm seconds={status.cobExpirationS} />
          <p className="text-xs text-muted">Antes de baixar, o sistema confere cada Pix na própria API do Itaú. A cada 15 minutos uma rotina confere os Pix em aberto, caso algum aviso se perca.</p>
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
    </div>
  );
}

/** Mostra o prazo na maior unidade exata (dias, horas ou minutos). */
export function splitExpiration(s: number): { amount: number; unit: "minutos" | "horas" | "dias" } {
  if (s % 86400 === 0) return { amount: s / 86400, unit: "dias" };
  if (s % 3600 === 0) return { amount: s / 3600, unit: "horas" };
  return { amount: Math.max(1, Math.round(s / 60)), unit: "minutos" };
}

function PixExpirationForm({ seconds }: { seconds: number }) {
  const { run, pending, error, done } = useRun();
  const init = splitExpiration(seconds);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        run(() => setItauPixExpirationAction(Number(fd.get("amount")), String(fd.get("unit"))), "Prazo salvo. Vale para os próximos Pix gerados.");
      }}
    >
      <Field label="Prazo para o cliente pagar o Pix" htmlFor="ip-exp" hint="De 10 minutos a 30 dias. Depois disso o QR Code para de funcionar.">
        <Input id="ip-exp" name="amount" type="number" min={1} step={1} defaultValue={init.amount} required className="w-24" />
      </Field>
      <Select aria-label="Unidade do prazo" name="unit" defaultValue={init.unit} className="w-32">
        <option value="minutos">minutos</option>
        <option value="horas">horas</option>
        <option value="dias">dias</option>
      </Select>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>Salvar prazo</Button>
      {error ? <span role="alert" className="w-full text-xs text-danger">{error}</span> : null}
      {done ? <span className="w-full text-xs text-success">{done}</span> : null}
    </form>
  );
}

export type BolecodeStatusView = {
  available: boolean; enabled: boolean; agency: string; account: string; dac: string; wallet: string; finePct: number; interestPct: number; nextNumber: number;
  bolecodeUrl: string | null; queryUrl: string | null; cashUrl: string | null; testedAt: string | null; sandbox: boolean;
  defaults: { prod: { bolecode: string; consulta: string; cobranca: string }; sandbox: { bolecode: string; consulta: string; cobranca: string } };
};

export function BolecodeConfigPanel({ status }: { status: BolecodeStatusView }) {
  const { run, pending, error, done } = useRun();
  if (!status.available) return <p className="text-sm text-muted">Configure primeiro o Pix Itaú acima: o boleto usa as mesmas credenciais, certificado e chave Pix.</p>;
  const urls = status.sandbox ? status.defaults.sandbox : status.defaults.prod;
  return (
    <div className="space-y-4">
      <Alert tone="info">
        Boleto registrado no Itaú com QR Code Pix: o cliente paga pelo código de barras ou pelo Pix. Pago no Pix, a baixa é na hora (mesmo aviso do Pix Itaú); pago no código de barras, a conferência a cada 15 minutos dá a baixa. O produto de boleto (cobrança) precisa estar liberado para o client_id do escritório no Itaú.
      </Alert>
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); run(() => saveBolecodeConfigAction(fd), "Dados do boleto salvos. Faça o teste e depois ligue."); }}>
        <Field label="Agência" htmlFor="bc-ag"><Input id="bc-ag" name="agency" inputMode="numeric" maxLength={4} defaultValue={status.agency} required /></Field>
        <Field label="Conta (sem o dígito)" htmlFor="bc-cc"><Input id="bc-cc" name="account" inputMode="numeric" maxLength={7} defaultValue={status.account.replace(/^0+(?=\d)/, "")} required /></Field>
        <Field label="Dígito da conta" htmlFor="bc-dac"><Input id="bc-dac" name="dac" inputMode="numeric" maxLength={1} defaultValue={status.dac} required /></Field>
        <Field label="Multa após o vencimento (%)" htmlFor="bc-mu" hint="Até 2%."><Input id="bc-mu" name="finePct" inputMode="decimal" defaultValue={String(status.finePct).replace(".", ",")} required /></Field>
        <Field label="Juros ao mês (%)" htmlFor="bc-ju" hint="Até 1%."><Input id="bc-ju" name="interestPct" inputMode="decimal" defaultValue={String(status.interestPct).replace(".", ",")} required /></Field>
        <Field label="Carteira" htmlFor="bc-ca" hint="Normalmente 109."><Input id="bc-ca" name="wallet" inputMode="numeric" maxLength={3} defaultValue={status.wallet} required /></Field>
        <details className="text-sm sm:col-span-3">
          <summary className="cursor-pointer text-muted">Avançado</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field label="Próximo nosso número" htmlFor="bc-nn" hint={`Atual: ${status.nextNumber}. Só aumenta; use se o escritório já emite boletos nesta carteira por outro sistema.`}><Input id="bc-nn" name="nextNumber" inputMode="numeric" placeholder={String(status.nextNumber)} /></Field>
            <Field label="URL da emissão (boleto com Pix)" htmlFor="bc-u1" hint={`Padrão: ${urls.bolecode}`}><Input id="bc-u1" name="bolecodeUrl" defaultValue={status.bolecodeUrl ?? ""} placeholder={urls.bolecode} /></Field>
            <Field label="URL da consulta" htmlFor="bc-u2" hint={`Padrão: ${urls.consulta}`}><Input id="bc-u2" name="queryUrl" defaultValue={status.queryUrl ?? ""} placeholder={urls.consulta} /></Field>
            <Field label="URL da baixa (cancelamento)" htmlFor="bc-u3" hint={`Padrão: ${urls.cobranca}`}><Input id="bc-u3" name="cashUrl" defaultValue={status.cashUrl ?? ""} placeholder={urls.cobranca} /></Field>
          </div>
        </details>
        <div className="sm:col-span-3"><Button type="submit" loading={pending}>Salvar dados do boleto</Button></div>
      </form>
      {status.agency ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm">
          <Button variant="secondary" size="sm" loading={pending} onClick={() => run(() => testBolecodeAction(), "O Itaú aceitou a simulação do boleto (nada foi registrado).")}>Testar (simulação no Itaú)</Button>
          <span className="text-xs text-muted">Último teste: {fmt(status.testedAt)}</span>
          <Badge tone={status.enabled ? "success" : "neutral"}>{status.enabled ? "Boleto Itaú ligado" : "Boleto Itaú desligado"}</Badge>
          <Button size="sm" variant={status.enabled ? "ghost" : "primary"} loading={pending} onClick={() => run(() => setBolecodeEnabledAction(!status.enabled))}>{status.enabled ? "Desligar" : "Ligar"}</Button>
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
    </div>
  );
}

export type PixChargeRow = { id: string; txid: string; kind: string; status: string; value: string; paidValue: string | null; dueDate: string | null; expiresAt: string | null; paidAt: string | null; pixCopiaECola: string | null; qrDataUrl: string | null; boletoLine?: string | null; boletoOurNumber?: string | null };
const ST: Record<string, { label: string; tone: "success" | "info" | "warning" | "neutral" }> = {
  PENDING: { label: "Aguardando pagamento", tone: "info" },
  PAID: { label: "Pago — baixa feita", tone: "success" },
  EXPIRED: { label: "Expirado", tone: "warning" },
  CANCELED: { label: "Cancelado", tone: "neutral" },
};
const brl = (v: string) => `R$ ${v.replace(".", ",")}`;
const ymd = (v: string) => v.split("-").reverse().join("/");

const fmtLine = (l: string) => (l.length === 47 ? `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}` : l);

export function PixItauCard({ entryId, rows, enabled, boletoEnabled = false, canWrite }: { entryId: string; rows: PixChargeRow[]; enabled: boolean; boletoEnabled?: boolean; canWrite: boolean }) {
  const { run, pending, error, done } = useRun();
  const [copied, setCopied] = React.useState<string | null>(null);
  return (
    <div className="space-y-3">
      {!enabled && !boletoEnabled ? <p className="text-sm text-muted">O Pix Itaú está desligado ou não configurado (Financeiro → Cobrança).</p> : null}
      {(enabled || boletoEnabled) && canWrite ? (
        <div className="flex flex-wrap gap-2">
          {enabled ? <Button size="sm" loading={pending} onClick={() => run(() => createPixChargeAction(entryId, "COB"))}>Gerar Pix</Button> : null}
          {enabled ? <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => createPixChargeAction(entryId, "COBV"))}>Gerar Pix com vencimento</Button> : null}
          {boletoEnabled ? <Button size="sm" variant={enabled ? "secondary" : "primary"} loading={pending} onClick={() => run(() => createBolecodeAction(entryId), "Boleto registrado no Itaú.")}>Gerar boleto com Pix</Button> : null}
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="rounded-lg border border-border p-3 text-sm" data-testid="pix-itau-charge">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{r.kind === "BOLECODE" ? `Boleto com Pix · vence ${r.dueDate ? ymd(r.dueDate) : ""}` : r.kind === "COBV" ? `Pix com vencimento ${r.dueDate ? ymd(r.dueDate) : ""}` : "Pix imediato"} · {brl(r.value)}</span>
              <Badge tone={ST[r.status]?.tone ?? "neutral"}>{ST[r.status]?.label ?? r.status}</Badge>
            </div>
            {r.status === "PAID" ? <p className="mt-1 text-xs text-muted">Recebido {r.paidValue ? brl(r.paidValue) : ""} em {r.paidAt ? new Date(r.paidAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—"}</p> : null}
            {r.kind === "BOLECODE" && r.status === "PENDING" && r.boletoLine ? (
              <div className="mt-2 space-y-2">
                <p className="text-xs text-muted">Linha digitável</p>
                <p className="break-all font-mono text-sm" data-testid="boleto-line">{fmtLine(r.boletoLine)}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(r.boletoLine!); setCopied(`l-${r.id}`); }}>{copied === `l-${r.id}` ? "Copiado" : "Copiar linha digitável"}</Button>
                  <a href={`/boleto-itau/${r.id}`} target="_blank" rel="noopener" className="inline-flex items-center rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface">Abrir boleto para imprimir / PDF</a>
                  {!r.pixCopiaECola && canWrite ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => checkPixChargeAction(r.id, entryId), "Conferido no Itaú.")}>Conferir pagamento</Button> : null}
                  {!r.pixCopiaECola && canWrite ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => cancelPixChargeAction(r.id, entryId), "Boleto baixado (cancelado) no Itaú.")}>Cancelar boleto</Button> : null}
                </div>
              </div>
            ) : null}
            {r.status === "PENDING" && r.pixCopiaECola ? (
              <div className="mt-2 space-y-2">
                {r.qrDataUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img alt="QR Code do Pix" className="h-44 w-44 rounded border border-border bg-white p-1" src={r.qrDataUrl} />
                  </>
                ) : null}
                <textarea readOnly aria-label="Pix Copia e Cola" className="w-full rounded border border-border bg-surface p-2 font-mono text-xs" rows={3} value={r.pixCopiaECola} onFocus={(e) => e.currentTarget.select()} />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(r.pixCopiaECola!); setCopied(r.id); }}>{copied === r.id ? "Copiado" : "Copiar Pix Copia e Cola"}</Button>
                  {canWrite ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => checkPixChargeAction(r.id, entryId), "Conferido no Itaú.")}>Conferir pagamento</Button> : null}
                  {canWrite ? <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => cancelPixChargeAction(r.id, entryId), r.kind === "BOLECODE" ? "Boleto baixado (cancelado) no Itaú." : undefined)}>{r.kind === "BOLECODE" ? "Cancelar boleto" : "Cancelar Pix"}</Button> : null}
                </div>
                {r.expiresAt ? <p className="text-xs text-muted">Válido até {new Date(r.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.</p> : null}
              </div>
            ) : null}
            <p className="mt-1 text-xs text-muted">{r.kind === "BOLECODE" ? `nosso número ${r.boletoOurNumber ?? "—"} · ` : ""}txid {r.txid}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Atalho de um clique: gera o Pix (cob) e abre o lançamento já com o QR Code e o Copia e Cola. Se já houver Pix em aberto, só abre. */
export function QuickPixButton({ entryId, openPix }: { entryId: string; openPix: boolean }) {
  const router = useRouter();
  const { run, pending, error } = useRun();
  const go = () => router.push(`/financeiro/lancamentos/${entryId}#pix-itau`);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      {openPix ? (
        <Button size="sm" variant="secondary" onClick={go}>Ver Pix</Button>
      ) : (
        <Button size="sm" loading={pending} onClick={() => run(() => createPixChargeAction(entryId, "COB"), undefined, go)}>Cobrar no Pix</Button>
      )}
      {error ? <span role="alert" className="max-w-xs text-right text-xs text-danger">{error}</span> : null}
    </span>
  );
}
