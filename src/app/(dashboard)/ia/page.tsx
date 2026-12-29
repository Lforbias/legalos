import { AI_UNAVAILABLE } from "@/lib/ai/unavailable";
import { GroundedSearchPanel } from "@/modules/ai/grounded-search-panel";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { AskPanel } from "@/modules/ai/ask-panel";
import { EnableToggle } from "@/modules/ai/enable-toggle";
import { DraftPanel, JurisPanel } from "@/modules/ai/tools-ui";
import { ProviderForm } from "@/modules/rute/provider-form";
import { can } from "@/server/context";
import { aiStatus } from "@/server/services/ai.service";
import { listCaseOptions } from "@/server/services/case.service";
import { getRuteSettings } from "@/server/services/rute-settings.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Inteligência artificial" };

export default async function AiPage({ searchParams }: { searchParams: Promise<{ processo?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "ai:use")) return <AccessDenied />;
  const sp = await searchParams;
  const [status, caseRows] = await Promise.all([aiStatus(ctx), can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([])]);
  const cases = caseRows.map((c) => ({ id: c.id, label: c.number ? `${c.title} (${c.number})` : c.title }));
  const provider = can(ctx, "integrations:manage") ? await getRuteSettings(ctx) : null;
  const disabledReason = !status.providerConfigured
    ? AI_UNAVAILABLE
    : !status.orgEnabled
      ? "A IA está desligada neste escritório. Quem administra as integrações pode ligá-la abaixo."
      : null;
  const pct = Math.min(100, Math.round((status.usedThisMonth / status.monthlyLimit) * 100));
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Inteligência artificial" description="Perguntas sobre um processo, respondidas só com os dados que você já pode ver no LegalOS, sempre com fontes." />
      <div className="space-y-4">
        {!status.providerConfigured || !status.orgEnabled ? (
          <ol className="space-y-1 rounded-lg border border-border bg-surface p-4 text-sm" data-testid="ai-steps">
            <li>{status.providerConfigured ? "✓" : "1."} Configurar o provedor de IA e a chave{status.providerConfigured ? " (feito)" : provider ? ", no quadro “Provedor de IA do escritório”" : " (fale com quem administra o escritório)"}</li>
            <li>2. Ligar a IA no escritório, no botão do cartão “Situação”</li>
          </ol>
        ) : null}
        <p className="rounded-lg border border-border bg-surface-2 p-3 text-xs text-muted">
          Ao perguntar, os dados do processo escolhido (partes, andamentos, prazos, tarefas, intimações, nomes de documentos e o início do texto extraído de até 5 documentos) são enviados ao provedor de IA. CPF/CNPJ e e-mails são ocultados e o cadastro de clientes não é enviado. A pergunta e a resposta não ficam gravadas; só o consumo.
        </p>
        <Card>
          <CardHeader title="Situação" action={status.providerConfigured && status.orgEnabled ? <Badge tone="success">Ativa</Badge> : <Badge tone="warning">Desligada</Badge>} />
          <CardBody className="space-y-2 text-sm">
            <p>Modelo: {status.model ?? "—"}</p>
            <p data-testid="ai-usage">Uso neste mês: {status.usedThisMonth.toLocaleString("pt-BR")} de {status.monthlyLimit.toLocaleString("pt-BR")} tokens ({pct}%)</p>
            {can(ctx, "integrations:manage") && (status.providerConfigured || status.orgEnabled) ? <EnableToggle enabled={status.orgEnabled} /> : null}
          </CardBody>
        </Card>
        {provider ? (
          <ProviderForm provider={provider.provider} model={provider.model} hasOfficeKey={provider.hasOfficeKey} />
        ) : null}
        <AskPanel cases={cases} initialCaseId={sp.processo ?? ""} disabledReason={disabledReason} />
        {!disabledReason ? (
          <>
            <Card><CardHeader title="Pesquisa pública com fontes" description="Consulta externa com Google/Gemini; fontes e síntese para conferência."/><CardBody><GroundedSearchPanel/></CardBody></Card>
            <Card><CardHeader title="Pesquisa de jurisprudência (mapa de pesquisa)" description="Teses, termos de busca e o que conferir. Não afirma precedentes." /><CardBody><JurisPanel cases={cases} /></CardBody></Card>
            {can(ctx, "petitions:write") ? <Card><CardHeader title="Minuta de peça" description="Rascunho para o advogado revisar. Nada é protocolado." /><CardBody><DraftPanel cases={cases} /></CardBody></Card> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
