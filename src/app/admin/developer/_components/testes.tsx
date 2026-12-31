import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SwitchOffButton, TestButton } from "@/modules/platform/developer-controls";
import { INTEGRATION_TESTS, SWITCH_LABELS, switchesOverview, type SwitchKeyP } from "@/server/services/developer.service";
import type { PC } from "./shared";
import { Empty, Table } from "./ui";

export async function Testes({ pc }: { pc: PC }) {
  const sw = await switchesOverview(pc);
  const keys = Object.keys(SWITCH_LABELS) as SwitchKeyP[];
  return (
    <>
      <Card>
        <CardHeader title="Testar integrações" description="Cada teste faz uma chamada mínima e devolve só “ok ou falhou”, o tempo e uma mensagem curta. O teste de e-mail só conecta ao servidor: nenhuma mensagem é enviada. Todo teste é auditado." />
        <CardBody>{(Object.keys(INTEGRATION_TESTS) as (keyof typeof INTEGRATION_TESTS)[]).map((k) => <TestButton key={k} k={k} label={INTEGRATION_TESTS[k]} />)}</CardBody>
      </Card>
      <Card>
        <CardHeader title="Interruptores por escritório" description="Visão do que está ligado em cada escritório. Aqui o dono só pode DESLIGAR (parada de emergência, auditada); religar é decisão do escritório. Cobrança no WhatsApp continua desligada até a Dra. Talita autorizar." />
        {sw.length === 0 ? <Empty>Nenhum escritório.</Empty> : (
          <Table caption="Interruptores por escritório" head={["Escritório", ...keys.map((k) => SWITCH_LABELS[k])]}>
            {sw.map((o) => (
              <tr key={o.id} className="align-top">
                <td className="font-medium">{o.name} {o.suspended ? <Badge tone="danger">suspenso</Badge> : null}</td>
                {keys.map((k) => (
                  <td key={k}>
                    {o.on[k] ? <div className="space-y-1"><Badge tone="success">ligado{k === "djen" || k === "mni" ? ` (${o.counts[k]})` : ""}</Badge><div><SwitchOffButton orgId={o.id} k={k} orgName={o.name} label={SWITCH_LABELS[k]} /></div></div> : <Badge tone="neutral">desligado</Badge>}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
