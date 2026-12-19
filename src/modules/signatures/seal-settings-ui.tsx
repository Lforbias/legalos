"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { useRun } from "@/modules/kanban/use-run";
import { saveSealSettingsAction, testSealSettingsAction } from "./actions";

export type SealSettingsProps = {
  certificateId: string | null;
  tsaEnabled: boolean;
  tsaUrl: string | null;
  vault: boolean;
  certificates: { id: string; label: string; subjectCn: string; validUntil: string }[];
};

/** Selo ICP-Brasil (certificado A1 do escritório) e carimbo do tempo nos PDFs finais da Assinatura LegalOS. */
export function SealSettingsForm(p: SealSettingsProps) {
  const [cert, setCert] = React.useState(p.certificateId ?? "");
  const [tsa, setTsa] = React.useState(p.tsaEnabled);
  const [url, setUrl] = React.useState(p.tsaUrl ?? "");
  const [tested, setTested] = React.useState<string | null>(null);
  const run = useRun();
  const testRun = useRun();
  if (!p.vault) return <Alert tone="warning">O cofre de certificados não está configurado neste servidor (falta CERT_ENCRYPTION_KEY). Peça a quem administra o sistema.</Alert>;
  if (p.certificates.length === 0) return <p className="text-sm text-muted" data-testid="seal-no-cert">Nenhum certificado A1 vigente no cofre. Envie o certificado do escritório em Certificados e volte aqui.</p>;
  return (
    <form className="space-y-3" data-testid="seal-settings" onSubmit={(e) => { e.preventDefault(); setTested(null); run.run(() => saveSealSettingsAction({ certificateId: cert || null, tsaEnabled: Boolean(cert) && tsa, tsaUrl: url.trim() || null }), "Configuração salva."); }}>
      <Field label="Certificado ICP-Brasil do selo" htmlFor="seal-cert" hint="Escolher aqui autoriza o sistema a usar este certificado, só para selar os PDFs finais, e cada uso fica registrado.">
        <Select id="seal-cert" value={cert} onChange={(e) => setCert(e.target.value)}>
          <option value="">Sem selo ICP-Brasil (só o selo do LegalOS)</option>
          {p.certificates.map((c) => <option key={c.id} value={c.id}>{c.label} — {c.subjectCn} (vence {c.validUntil})</option>)}
        </Select>
      </Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tsa} disabled={!cert} onChange={(e) => setTsa(e.target.checked)} data-testid="seal-tsa-enabled" /> Pedir carimbo do tempo (RFC 3161)</label>
      {tsa && cert ? (
        <Field label="Endereço do servidor de carimbo do tempo" htmlFor="seal-tsa" hint="Para valer como carimbo ICP-Brasil é preciso contratar uma Autoridade de Carimbo do Tempo credenciada e usar o endereço que ela fornecer. Servidores gratuitos servem como prova extra, mas sem o selo oficial.">
          <Input id="seal-tsa" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" maxLength={500} inputMode="url" />
        </Field>
      ) : null}
      {run.error ? <Alert tone="error">{run.error}</Alert> : null}
      {run.done ? <Alert tone="success">{run.done}</Alert> : null}
      {testRun.error ? <Alert tone="error">{testRun.error}</Alert> : null}
      {tested ? <Alert tone="success"><span data-testid="seal-test-ok">{tested}</span></Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={run.pending} data-testid="seal-save">Salvar</Button>
        {p.certificateId ? <Button type="button" size="sm" variant="secondary" loading={testRun.pending} data-testid="seal-test" onClick={() => testRun.run(testSealSettingsAction, undefined, (d) => setTested(d ? `Teste ok: PDF assinado por ${d.subject}${d.timestamped ? ", com carimbo do tempo" : ", sem carimbo do tempo"}.` : null))}>Testar com um PDF de exemplo</Button> : null}
      </div>
    </form>
  );
}
