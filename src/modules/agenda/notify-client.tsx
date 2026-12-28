import { buttonVariants } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatPhone } from "@/lib/format/phone";
import { waLink } from "@/lib/whatsapp/wa-link";

/** Aviso de audiência com a mensagem pronta. Nada é enviado sozinho: a pessoa revisa e manda pelo WhatsApp. */
export function NotifyClient({ name, phone, date, time, location }: { name: string; phone: string | null; date: string; time: string; location: string }) {
  const message = [`Olá, ${name}.`, `Sua audiência está marcada para ${date}${time ? ` às ${time}` : ""}.`, location ? `Local: ${location}` : ""].filter(Boolean).join("\n");
  const href = waLink(phone, message);
  return (
    <Card className="mb-4" data-testid="avisar-cliente">
      <CardHeader title="Avisar o cliente" description={href ? `${name} · ${formatPhone(phone)}` : `${name} não tem telefone utilizável no cadastro: copie a mensagem.`} />
      <CardBody className="space-y-3">
        <textarea readOnly rows={3} value={message} aria-label="Mensagem para o cliente" className="w-full rounded-lg border border-border bg-bg/45 p-3 text-sm" />
        {href ? <a href={href} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "secondary", size: "sm" })}>Abrir no WhatsApp</a> : null}
      </CardBody>
    </Card>
  );
}
