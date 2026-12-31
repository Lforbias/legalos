import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { sql } from "@/server/audience/store";
import { estadoBusca, listarRemocoes } from "@/server/busca/service";
import { manage } from "./actions";

const quando = (iso: string) => new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

/** Interruptor, contagem de consultas e pedidos de remoção da consulta pública. */
export async function CartaoBusca() {
  const [estado, remocoes, numeros] = await Promise.all([
    estadoBusca(),
    listarRemocoes(),
    // Só contagem: o que foi consultado não é gravado.
    sql<{ hoje: number; semana: number; mes: number; demos: number }>(
      `SELECT count(*) FILTER (WHERE created_at>now()-interval '24 hours')::int hoje,
 count(*) FILTER (WHERE created_at>now()-interval '7 days')::int semana,
 count(*)::int mes,
 (SELECT count(*)::int FROM audience_events WHERE origin='busca' AND kind='demo') demos
 FROM audience_events WHERE kind='busca' AND created_at>now()-interval '30 days'`,
    ),
  ]);
  const n = numeros[0];
  const pendentes = remocoes.filter((r) => r.status === "pendente");
  return (
    <Card>
      <CardHeader title="Consulta pública (LegalOS Busca)" />
      <CardBody className="space-y-3 text-sm">
        <p>
          <Badge tone={estado.ativa ? "success" : "neutral"}>{estado.ativa ? "Ligada" : "Desligada"}</Badge>{" "}
          {!estado.termosAprovados && "Para ligar, aprove antes os termos e a privacidade em Liberação de lançamento."}
          {estado.pausadaAte && `A fonte recusou consultas. Pausada até ${quando(estado.pausadaAte)}.`}
        </p>
        <form action={manage}>
          <input type="hidden" name="action" value="busca" />
          <input type="hidden" name="estado" value={estado.ligadaNoAdmin ? "desligar" : "ligar"} />
          <Button type="submit" size="sm" variant={estado.ligadaNoAdmin ? "secondary" : "primary"} disabled={!estado.ligadaNoAdmin && !estado.termosAprovados}>
            {estado.ligadaNoAdmin ? "Desligar a consulta" : "Ligar a consulta"}
          </Button>
        </form>
        <p className="text-muted">
          Consultas: {n?.hoje ?? 0} nas últimas 24 horas, {n?.semana ?? 0} em 7 dias, {n?.mes ?? 0} em 30 dias. Pedidos de demonstração: {n?.demos ?? 0}. O que foi consultado não é gravado.
        </p>
        <h3 className="text-base">Pedidos de remoção</h3>
        {!remocoes.length && <p className="text-muted">Nenhum pedido recebido.</p>}
        {!!remocoes.length && <p className="text-muted">{pendentes.length} aguardando análise. Em geral o item já fica oculto; quando já houve recusa para ele, ou passou do teto diário, só some com “Manter oculto”.</p>}
        {remocoes.map((r) => (
          <article key={r.id} className="space-y-2 border-t border-border py-3">
            <p className="break-words">
              <Badge>{r.status}</Badge> {r.tipo}: {r.alvo}
            </p>
            <p className="whitespace-pre-wrap break-words">{r.motivo}</p>
            <p className="break-words text-muted">
              {r.nome} · {r.email} · {quando(r.criadoEm)}
            </p>
            <form action={manage} className="flex flex-wrap gap-2">
              <input type="hidden" name="action" value="remocao" />
              <input type="hidden" name="id" value={r.id} />
              {r.status !== "mantida" && (
                <Button type="submit" size="sm" name="status" value="mantida">Manter oculto</Button>
              )}
              {r.status !== "recusada" && (
                <Button type="submit" size="sm" variant="secondary" name="status" value="recusada">Recusar e voltar a mostrar</Button>
              )}
            </form>
          </article>
        ))}
      </CardBody>
    </Card>
  );
}
