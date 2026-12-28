import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants as bv } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { fromCents, toCents } from "@/lib/finance/money";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { FeeConfigPanel } from "@/modules/finance/fee-ui";
import { QuickPixButton } from "@/modules/finance/pix-itau-ui";
import { BolecodeConfigPanel, ItauPixConfigPanel } from "@/modules/finance/pix-itau-ui";
import { getBolecodeStatus } from "@/server/services/fee-bolecode-itau.service";
import { ItauStatementConfigPanel } from "@/modules/finance/itau-statement-ui";
import { getItauStatementStatus } from "@/server/services/itau-statement.service";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { can } from "@/server/context";
import { getFeeAsaasStatus } from "@/server/services/fee-charge.service";
import { getItauPixStatus, pixQuickChargeInfo } from "@/server/services/fee-pix-itau.service";
import { listAccounts, listEntries } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Cobrança por Pix e boleto" };

export default async function CobrancaPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:manage")) return <AccessDenied />;
  const [status, accounts, itau, boleto, extrato] = await Promise.all([getFeeAsaasStatus(ctx), listAccounts(ctx), getItauPixStatus(ctx), getBolecodeStatus(ctx), getItauStatementStatus(ctx)]);
  const open = await listEntries(ctx, { kind: "RECEIVABLE", status: "aberto" });
  const pix = await pixQuickChargeInfo(ctx, open.items);
  const acc = accounts.map((a) => ({ id: a.id, name: a.name }));
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Cobrança por Pix e boleto" description="Gere Pix e boleto (Itaú ou Asaas) de honorários. Quando o cliente paga, o sistema dá a baixa sozinho no lançamento." />
      <FinanceNav current="cobranca" />
      <Card className="mb-4">
        <CardHeader title="A cobrar" description="Valores a receber em aberto." />
        {open.items.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nada a cobrar no momento.</p> : null}
        <ul className="divide-y divide-border">
          {open.items.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <Link href={`/financeiro/lancamentos/${e.id}`} className="font-medium text-primary-text hover:underline">{e.description}</Link>
                <p className="text-xs text-muted">vence {formatYmd(e.dueDate.toISOString().slice(0, 10))}{e.clientName ? ` · ${e.clientName}` : ""}</p>
              </div>
              <span className="tabular-nums">{formatMoneyBR(fromCents((toCents(e.amount.toString()) ?? 0n) - (toCents(e.paidAmount.toString()) ?? 0n)))}</span>
              {pix[e.id] ? <QuickPixButton entryId={e.id} openPix={pix[e.id]!.openPix} /> : <Link href={`/financeiro/lancamentos/${e.id}`} className={bv({ size: "sm" })}>Cobrar</Link>}
            </li>
          ))}
        </ul>
        {open.total > open.items.length ? <p className="px-4 py-2 text-xs text-muted">Mostrando {open.items.length} de {open.total}. <Link className="text-primary-text hover:underline" href="/financeiro/lancamentos?tipo=receber">Ver todos</Link></p> : null}
      </Card>
      <details className="rounded-xl border border-border bg-surface">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Configurar banco (peça ao seu contador ou suporte)</summary>
        <div className="border-t border-border p-3">
      <Card>
        <CardHeader title="Pix Itaú (API Pix do banco)" description="Gere Pix de honorários direto na conta Itaú do escritório. O Itaú avisa na hora quando o cliente paga e o sistema dá a baixa." />
        <CardBody><ItauPixConfigPanel status={{ ...itau, certNotAfter: iso(itau.certNotAfter), webhookRegisteredAt: iso(itau.webhookRegisteredAt), webhookLastAt: iso(itau.webhookLastAt) }} accounts={acc} /></CardBody>
      </Card>
      <Card className="mt-4" id="boleto-itau">
        <CardHeader title="Boleto Itaú com Pix (bolecode)" description="Boleto registrado na conta Itaú do escritório, com QR Code Pix. O cliente paga como preferir e a baixa é automática." />
        <CardBody><BolecodeConfigPanel status={{ ...boleto, testedAt: iso(boleto.testedAt) }} /></CardBody>
      </Card>
      <Card className="mt-4" id="extrato-itau">
        <CardHeader title="Extrato Itaú (conciliação bancária)" description="Traz o extrato da conta corrente Itaú para a conciliação, sem precisar baixar arquivo." />
        <CardBody><ItauStatementConfigPanel status={{ ...extrato, certNotAfter: iso(extrato.certNotAfter), lastImportAt: iso(extrato.lastImportAt) }} accounts={acc} reconciliationOn={reconciliationEnabled()} /></CardBody>
      </Card>
      <Card className="mt-4"><CardHeader title="Asaas" description="Pix e boleto pela conta Asaas do escritório." /><CardBody><FeeConfigPanel status={status} accounts={acc} /></CardBody></Card>
        </div>
      </details>
    </div>
  );
}
