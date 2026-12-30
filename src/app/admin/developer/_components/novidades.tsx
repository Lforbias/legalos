import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PHASES_2, PHASES_3, PHASES_4, PHASES_5, PHASES_6, PHASES_7, RELEASES, TEAM_TODO, type Phase } from "@/lib/updates";
import { SectionNav } from "./ui";

const PHASE_BADGE: Record<Phase["status"], "success" | "info" | "neutral"> = { feita: "success", "em andamento": "info", "a fazer": "neutral" };

function PhaseList({ phases }: { phases: Phase[] }) {
  const done = phases.filter((p) => p.status === "feita").length;
  return (
    <>
      <p className="px-4 pb-2 text-sm text-muted">{done} de {phases.length} fases concluídas</p>
      <ul className="divide-y divide-border">
        {phases.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
            <span className="w-20 font-mono text-xs text-muted">{p.id}</span>
            <span className="min-w-0 flex-1">{p.title}</span>
            <Badge tone={PHASE_BADGE[p.status]}>{p.status}</Badge>
          </li>
        ))}
      </ul>
    </>
  );
}

export function Novidades() {
  return (
    <>
      <SectionNav label="Versões" groups={[{ links: [["feito", "Já feito"], ["v2", "2.0.0"], ["v3", "3.0.0"], ["v4", "4.0.0"], ["v5", "5.0.0"], ["v6", "6.0.0"], ["v7", "7.0.0"], ["pendencias", "Pendências da equipe"]] }]} />
      <Card id="feito" className="scroll-mt-24">
        <CardHeader title="Já feito (mais recente primeiro)" description="Cada entrega instalada no servidor. Para saber se a sua instalação está atualizada, confira se a migração da última entrega aparece como aplicada." />
        <CardBody className="space-y-5">
          {RELEASES.map((r) => (
            <section key={r.id} aria-label={r.title}>
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                <span className="font-mono text-xs text-muted">{r.id}</span> {r.title} <Badge tone="success">entregue</Badge>
                <span className="text-xs font-normal text-muted">{r.when}{r.migration ? ` · migração ${r.migration}` : ""}</span>
              </h3>
              <ul className="mt-1 list-disc space-y-0.5 pl-6 text-sm text-muted">{r.items.map((it, i) => <li key={i}>{it}</li>)}</ul>
            </section>
          ))}
        </CardBody>
      </Card>
      <Card id="v2" className="scroll-mt-24">
        <CardHeader title="Versão 2.0.0 — o que falta" description="Fecha o que o Astrea faz e o LegalOS ainda não. A versão vira 2.0.0 quando todas as fases estiverem feitas e verificadas." />
        <PhaseList phases={PHASES_2} />
      </Card>
      <Card id="v3" className="scroll-mt-24">
        <CardHeader title="Versão 3.0.0 — planejada" description="Fecha o que o LegalMail faz e o LegalOS ainda não (vem depois da 2.0.0)." />
        <PhaseList phases={PHASES_3} />
      </Card>
      <Card id="v4" className="scroll-mt-24">
        <CardHeader title="Versão 4.0.0 — planejada" description="Fecha o que o ChatGuru faz e o LegalOS ainda não (vem depois da 3.0.0). Plano em docs/roadmap-4.0.0.md." />
        <PhaseList phases={PHASES_4} />
      </Card>
      <Card id="v5" className="scroll-mt-24">
        <CardHeader title="Versão 5.0.0 — ideias de futuro" description="Ideias além dos concorrentes, nascidas da rotina do escritório. Plano em docs/roadmap-5.0.0.md." />
        <PhaseList phases={PHASES_5} />
      </Card>
      <Card id="v6" className="scroll-mt-24">
        <CardHeader title="Versão 6.0.0 — RUTE (MCP e aba de IA)" description="Servidor MCP e aba própria de Inteligência Artificial: a IA lê e propõe, só grava com confirmação. Plano em docs/roadmap-6.0.0.md." />
        <PhaseList phases={PHASES_6} />
      </Card>
      <Card id="v7" className="scroll-mt-24">
        <CardHeader title="Versão 7.0.0 — RUTE com voz e rotina do escritório (fila)" description="Fila de ideias, nada construído. Plano em docs/roadmap-7.0.0.md." />
        <PhaseList phases={PHASES_7} />
      </Card>
      <Card id="pendencias" className="scroll-mt-24">
        <CardHeader title="Pendências da equipe (sem código)" />
        <CardBody><ul className="list-disc space-y-1 pl-6 text-sm">{TEAM_TODO.map((t, i) => <li key={i}>{t}</li>)}</ul></CardBody>
      </Card>
    </>
  );
}
