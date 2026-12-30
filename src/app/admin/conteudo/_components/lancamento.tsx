import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { settings } from "@/server/audience/store";
import { Empty, Table } from "../../developer/_components/ui";
import { manage } from "../actions";
import { Check, Section, TextField } from "./shared";

export function LaunchSettings({ s }: { s: Awaited<ReturnType<typeof settings>> }) {
  return (
    <Section id="liberacao" title="Liberação de lançamento">
      <form action={manage} className="space-y-3">
        <input type="hidden" name="action" value="settings" />
        <div className="grid gap-4 md:grid-cols-2">
          <TextField scope="liberacao" name="reviewer" label="Responsável pela revisão jurídica" value={s.reviewer} />
          <TextField scope="liberacao" name="moderator" label="Responsável pela moderação" value={s.moderator} />
        </div>
        <Check name="legal" defaultChecked={s.legal_approved}>Confirmo que os termos, a privacidade e as regras foram revisados e aprovados pela assessoria jurídica.</Check>
        <Check name="blog" defaultChecked={s.blog_enabled}>Liberar publicações aprovadas do blog</Check>
        <Check name="community" defaultChecked={s.community_enabled}>Abrir comunidade para membros convidados</Check>
        <Button type="submit">Salvar configuração</Button>
      </form>
    </Section>
  );
}

export function Conversion({ counts }: { counts: { origin: string; kind: string; n: number }[] }) {
  return (
    <Section id="conversao" title="Origem e conversão">
      {counts.length ? (
        <div className="-mx-5">
          <Table caption="Origem e conversão" head={["Origem", "Evento", "Total"]}>
            {counts.map((c) => (
              <tr key={c.origin + c.kind}>
                <td>{c.origin}</td>
                <td>{c.kind}</td>
                <td className="tabular-nums">{c.n}</td>
              </tr>
            ))}
          </Table>
        </div>
      ) : <Empty>Nenhum evento registrado ainda.</Empty>}
      <p className="text-muted">Cadastros não geram autorização comercial. Pedidos explícitos de demonstração entram no Comercial com a etiqueta da origem.</p>
      <Link href="/admin/comercial" className="underline">Abrir Comercial →</Link>
    </Section>
  );
}
