import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { AnnouncementForm } from "@/modules/platform/announcement-form";
import { listAnnouncements } from "@/server/services/announcement.service";
import { listOrganizations } from "@/server/services/platform.service";
import { when, type PC } from "./shared";
import { Empty, Table } from "./ui";

const AUD = { ALL: "Todos", ORG: "Um escritório", USER: "Uma pessoa" } as const;
const KIND = { INFO: "Novidade", MAINTENANCE: "Manutenção", ALERT: "Alerta" } as const;

export async function Comunicados({ pc }: { pc: PC }) {
  const [orgs, hist] = await Promise.all([listOrganizations(pc, {}), listAnnouncements(pc, 20)]);
  return (
    <>
      <Card>
        <CardHeader title="Novo comunicado" description="Novidade, manutenção ou alerta, no sino do sistema e/ou no celular. Você confere quantas pessoas recebem antes de enviar." />
        <CardBody><AnnouncementForm orgs={orgs.items.map((o) => ({ id: o.id, name: o.name }))} /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Enviados" description="Máximo de 5 por hora. Quem desligou os comunicados no celular não recebe push; o sino continua." />
        {hist.length ? (
          <Table caption="Comunicados enviados" testId="ann-history" head={["Quando", "Tipo", "Título", "Público", "Pessoas", "Sistema", "Celular"]}>
            {hist.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap">{when(a.createdAt)}</td>
                <td>{KIND[a.kind as keyof typeof KIND] ?? a.kind}</td>
                <td>{a.title}</td>
                <td>{a.audience === "ORG" ? a.organization?.name ?? "Escritório" : AUD[a.audience as keyof typeof AUD] ?? a.audience}</td>
                <td>{a.recipients}</td>
                <td>{a.viaInApp ? a.inAppCount : "—"}</td>
                <td>{a.viaPush ? `${a.pushSent}${a.pushFailed ? ` (${a.pushFailed} falha)` : ""}` : "—"}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>Nenhum comunicado enviado ainda.</Empty>}
      </Card>
    </>
  );
}
