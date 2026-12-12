import type { Metadata } from "next";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { barcodeSvg, formatLine } from "@/lib/boleto/febraban";
import { NotFoundError } from "@/lib/permissions/check";
import { PrintButton } from "@/modules/judicial/central-list";
import { getBolecodeForPrint } from "@/server/services/fee-bolecode-itau.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Boleto" };

const brl = (v: string) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dmy = (ymd: string | null) => (ymd ? ymd.split("-").reverse().join("/") : "—");
const doc = (d: string | null | undefined) => {
  const x = (d ?? "").replace(/\D/g, "");
  if (x.length === 11) return x.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (x.length === 14) return x.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return d ?? "";
};

function Cell({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`border-b border-l border-black px-1.5 py-0.5 ${className}`}>
      <div className="text-[9px] uppercase leading-tight text-neutral-600">{label}</div>
      <div className="text-[12px] leading-snug">{children}</div>
    </div>
  );
}

export default async function BoletoItauPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireTenant();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const b = await getBolecodeForPrint(ctx, id).catch((e) => { if (e instanceof NotFoundError) notFound(); throw e; });
  const qr = b.pix ? await QRCode.toDataURL(b.pix, { errorCorrectionLevel: "M", margin: 1, width: 220 }) : null;
  const p = b.payer;
  const addr = p ? [[p.addressStreet, p.addressNumber, p.addressComplement].filter(Boolean).join(", "), p.addressDistrict, [p.addressCity, p.addressState].filter(Boolean).join("/"), p.addressZip ? `CEP ${p.addressZip}` : ""].filter(Boolean).join(" · ") : "";
  const ben = `Ag. ${b.beneficiary.agency} · Conta ${b.beneficiary.account}`;
  const instr = [
    b.finePct > 0 ? `Após o vencimento, multa de ${String(b.finePct).replace(".", ",")}%.` : "",
    b.interestPct > 0 ? `Juros de ${String(b.interestPct).replace(".", ",")}% ao mês.` : "",
    "Pague pelo código de barras ou pelo QR Code Pix.",
  ].filter(Boolean);
  const head = (
    <div className="flex items-end border-b-2 border-black pb-1">
      <span className="pr-3 text-lg font-bold">Itaú</span>
      <span className="border-x-2 border-black px-3 text-lg font-bold">341-7</span>
      <span className="flex-1 pl-3 text-right font-mono text-[13px] font-semibold tracking-tight">{formatLine(b.line)}</span>
    </div>
  );
  return (
    <main className="mx-auto max-w-[780px] bg-white p-6 text-black print:p-0">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <p className="text-sm text-neutral-600">{b.status === "PENDING" ? "Boleto em aberto." : b.status === "PAID" ? "Este boleto já foi pago." : "Este boleto foi cancelado/baixado e não deve ser pago."} Use “Imprimir” e escolha “Salvar como PDF” para enviar ao cliente.</p>
        <PrintButton />
      </div>
      {b.status !== "PENDING" ? <p className="mb-3 border-2 border-black p-2 text-center font-bold">{b.status === "PAID" ? "PAGO" : "CANCELADO — NÃO PAGAR"}</p> : null}

      {/* recibo do pagador */}
      <section aria-label="Recibo do pagador">
        <p className="mb-1 text-right text-[10px] uppercase">Recibo do pagador</p>
        {head}
        <div className="grid grid-cols-4 border-r border-black">
          <Cell label="Beneficiário" className="col-span-3">{b.beneficiary.name} · {ben}</Cell>
          <Cell label="Vencimento">{dmy(b.dueDate)}</Cell>
          <Cell label="Pagador" className="col-span-3">{p?.name} · {doc(p?.document)}</Cell>
          <Cell label="Valor do documento">{brl(b.value)}</Cell>
          <Cell label="Nosso número" className="col-span-2">{b.beneficiary.wallet}/{b.ourNumber}</Cell>
          <Cell label="Referência" className="col-span-2">{b.description}</Cell>
        </div>
      </section>

      <div className="my-5 border-t border-dashed border-neutral-500 text-center text-[9px] text-neutral-500">corte aqui</div>

      {/* ficha de compensação */}
      <section aria-label="Ficha de compensação">
        {head}
        <div className="grid grid-cols-[1fr_180px] border-r border-black">
          <Cell label="Local de pagamento">Pagável em qualquer banco ou pelo Pix (QR Code ao lado).</Cell>
          <Cell label="Vencimento"><b>{dmy(b.dueDate)}</b></Cell>
          <Cell label="Beneficiário">{b.beneficiary.name}</Cell>
          <Cell label="Agência / código do beneficiário">{b.beneficiary.agency}/{b.beneficiary.account}</Cell>
          <Cell label="Data do documento · espécie · aceite">{b.createdAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} · DM · N</Cell>
          <Cell label="Carteira / nosso número">{b.beneficiary.wallet}/{b.ourNumber}</Cell>
          <div className="flex gap-3 border-b border-l border-black p-1.5">
            <div className="flex-1 text-[11px]">
              <div className="text-[9px] uppercase text-neutral-600">Instruções</div>
              {instr.map((t) => <p key={t}>{t}</p>)}
              <p className="mt-1">{b.description}</p>
            </div>
            {qr ? (
              <div className="text-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qr} alt="QR Code Pix do boleto" className="h-28 w-28" />
                <p className="text-[9px]">Pague com Pix</p>
              </div>
            ) : null}
          </div>
          <Cell label="(=) Valor do documento"><b>{brl(b.value)}</b></Cell>
          <Cell label="Pagador" className="col-span-2">{p?.name} · {doc(p?.document)}<br /><span className="text-[11px]">{addr}</span></Cell>
        </div>
        <div className="mt-3 h-[52px] w-[103mm]" aria-hidden dangerouslySetInnerHTML={{ __html: barcodeSvg(b.barcode).replace("<svg ", '<svg width="100%" height="100%" ') }} />
        <p className="mt-1 text-right text-[9px] uppercase">Autenticação mecânica — Ficha de compensação</p>
      </section>
      {b.pix ? (
        <section className="mt-5 text-[10px] print:hidden">
          <p className="font-semibold">Pix Copia e Cola</p>
          <p className="break-all font-mono">{b.pix}</p>
        </section>
      ) : null}
    </main>
  );
}
