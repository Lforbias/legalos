import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EXPIRY_KINDS, listExpiries, type ExpiryItem } from "@/server/services/platform-expiry.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { ExpiryForm, ExpiryRowControls } from "./expiry-controls";

const dateBR = (iso: string) => iso.split("-").reverse().join("/");
const plural = (n: number) => `${n} ${n === 1 ? "dia" : "dias"}`;

function situation(i: ExpiryItem) {
  if (i.daysLeft === null) return <Badge tone="neutral">não foi possível descobrir</Badge>;
  if (i.state === "vencido") return <Badge tone="danger">venceu há {plural(-i.daysLeft)}</Badge>;
  return <Badge tone={i.state === "perto" ? "warning" : "success"}>{i.daysLeft === 0 ? "vence hoje" : `faltam ${plural(i.daysLeft)}`}</Badge>;
}

export async function ExpirySection({ pc }: { pc: PlatformCtx }) {
  const items = await listExpiries(pc);
  const urgent = items.filter((i) => i.state === "vencido" || i.state === "perto");
  return (
    <Card id="prazos" className="scroll-mt-24">
      <CardHeader title="Chaves e prazos a vencer" description="Prazos da própria plataforma: chaves, domínio e certificados. Guardamos só o nome e a data, nunca o segredo." />
      <CardBody className="space-y-3 text-sm">
        {urgent.length ? (
          <Alert tone={urgent.some((i) => i.state === "vencido") ? "error" : "warning"}>
            <strong>Atenção:</strong> {urgent.map((i) => `${i.name} ${i.state === "vencido" ? "já venceu" : i.daysLeft === 0 ? "vence hoje" : `vence em ${plural(i.daysLeft!)}`}`).join("; ")}.
          </Alert>
        ) : null}
        {items.length === 0 ? <p className="text-muted">Nada na lista ainda. Cadastre abaixo os prazos que você quer acompanhar.</p> : (
          <ul className="divide-y divide-border">
            {items.map((i) => (
              <li key={i.id ?? i.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="break-words font-medium">{i.name}</p>
                  <p className="text-xs text-muted">{EXPIRY_KINDS[i.kind]} · {i.id ? `cadastrado, avisa ${plural(i.warnDays)} antes` : "descoberto sozinho"}{i.expiresOn ? ` · vence em ${dateBR(i.expiresOn)}` : ""}</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {situation(i)}
                  {i.id && i.expiresOn ? <ExpiryRowControls key={i.expiresOn} id={i.id} name={i.name} expiresOn={i.expiresOn} /> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        <ExpiryForm kinds={Object.entries(EXPIRY_KINDS)} />
      </CardBody>
    </Card>
  );
}
