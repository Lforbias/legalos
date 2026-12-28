"use client";

import Link from "next/link";
import * as React from "react";
import { useLeaveGuard } from "@/components/forms/leave-guard";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import type { CalcResult } from "@/lib/calc/num";
import { JF_BENEFIT_LABEL, JF_BENEFIT_TYPES } from "@/lib/calc/jf";
import { TJSP_METHOD_LABEL, TJSP_METHODS } from "@/lib/calc/tjsp";
import { TERMINATION_LABEL, TERMINATION_TYPES } from "@/lib/calc/trabalhista";
import { ACTS } from "@/lib/calc/prazos";
import { CasePicker } from "@/modules/cases/case-picker";
import { runCalcAction, saveCalcAction } from "./actions";
import { deadlineLink } from "./deadline-link";
import { CalcResultView } from "./result-view";
import type { CalcKind } from "./schemas";

type F = { name: string; label: string; type?: "text" | "date" | "money" | "select" | "check" | "number"; options?: [string, string][]; hint?: string; defaultValue?: string };
type RowF = { name: string; label: string; type: "text" | "date" | "money"; wide?: boolean };


const FIELDS: Record<CalcKind, { fields: F[]; rows?: { key: string; label: string; add: string; cols: RowF[] } }> = {
  JF_ATRASADOS: {
    fields: [
      { name: "processo", label: "Processo (opcional)" }, { name: "autor", label: "Autor (opcional)" },
      { name: "benefitType", label: "Tipo de benefício", type: "select", options: JF_BENEFIT_TYPES.map((k) => [k, JF_BENEFIT_LABEL[k]]) },
      { name: "rmi", label: "RMI – renda mensal inicial (R$)", type: "money", hint: "Não vale no BPC/LOAS (usa o salário mínimo cadastrado)." },
      { name: "percent", label: "Percentual do benefício (%)", hint: "Em branco: 100% (50% no auxílio-acidente)." },
      { name: "dib", label: "DIB – início do benefício", type: "date" }, { name: "dip", label: "DIP – início do pagamento", type: "date", hint: "Os atrasados vão até o mês anterior à DIP." },
      { name: "citacao", label: "Data da citação", type: "date", hint: "Obrigatória só se houver parcelas anteriores a 30/06/2009." },
      { name: "dataBase", label: "Atualizar até", type: "date" },
      { name: "deducao", label: "Valor a deduzir (R$)", type: "money" },
      { name: "decimoTerceiro", label: "Incluir 13º (abono anual)", type: "check" },
    ],
  },
  TJSP: {
    fields: [
      { name: "processo", label: "Processo (opcional)" },
      { name: "metodo", label: "Metodologia da sentença", type: "select", options: TJSP_METHODS.map((k) => [k, TJSP_METHOD_LABEL[k]]) },
      { name: "dataBase", label: "Atualizar até (mês da tabela)", type: "date" },
      { name: "jurosMensais", label: "Juros mensais simples (%)", hint: "Em branco: 1%. Fazenda Pública: 0,5." },
      { name: "honorariosPercent", label: "Honorários (%)", hint: "Só se a sentença determinar." },
      { name: "multa10", label: "Multa de 10% (art. 523, §1º, CPC)", type: "check" },
    ],
    rows: { key: "itens", label: "Valores a atualizar", add: "Adicionar valor", cols: [{ name: "descricao", label: "Descrição", type: "text", wide: true }, { name: "valor", label: "Valor (R$)", type: "money" }, { name: "vencimento", label: "Vencimento", type: "date" }] },
  },
  TRABALHISTA: {
    fields: [
      { name: "processo", label: "Processo (opcional)" }, { name: "reclamante", label: "Reclamante (opcional)" },
      { name: "ajuizamento", label: "Ajuizamento da reclamação", type: "date", hint: "1ª instância, não a data do recurso." },
      { name: "dataBase", label: "Atualizar até", type: "date" },
      { name: "honorariosPercent", label: "Honorários do reclamante (%)", hint: "Os fixados a favor do procurador do reclamante." },
    ],
    rows: { key: "itens", label: "Verbas condenadas", add: "Adicionar verba", cols: [{ name: "nome", label: "Verba", type: "text", wide: true }, { name: "competencia", label: "Competência (qualquer dia do mês)", type: "date" }, { name: "valor", label: "Valor (R$)", type: "money" }] },
  },
  RESCISAO: {
    fields: [
      { name: "reclamante", label: "Empregado (opcional)" },
      { name: "tipo", label: "Tipo de rescisão", type: "select", options: TERMINATION_TYPES.map((k) => [k, TERMINATION_LABEL[k]]) },
      { name: "admissao", label: "Admissão", type: "date" }, { name: "demissao", label: "Demissão", type: "date" },
      { name: "salario", label: "Último salário (R$)", type: "money" },
      { name: "feriasVencidas", label: "Períodos de férias vencidas", type: "number", defaultValue: "0" },
      { name: "saldoFgts", label: "Saldo do FGTS (R$)", type: "money", hint: "Sem o extrato, o sistema estima e avisa." },
      { name: "incontroverso", label: "Valor incontroverso não pago (R$)", type: "money", hint: "Para a multa do art. 467." },
      { name: "atrasoPagamento", label: "Pagamento fora do prazo (art. 477)", type: "check" },
    ],
  },
  PRAZO: {
    fields: [
      { name: "processo", label: "Processo (opcional)" },
      { name: "actKey", label: "Ato", type: "select", options: ACTS.map((a) => [a.key, `${a.label} — ${a.days} dias ${a.type === "BUSINESS" ? "úteis" : "corridos"} (${a.basis})`]) },
      { name: "intimacao", label: "Data da intimação/publicação", type: "date" },
    ],
  },
};

export function CalculatorForm({ kind, caseId: initialCaseId, caseLabel, canCreateDeadline, today, defaults, firstRow }: { /** Vindos do processo; a pessoa pode editar. */ defaults?: Record<string, string>; firstRow?: Record<string, string>; today: string; kind: CalcKind; caseId: string | null; caseLabel?: string; canCreateDeadline?: boolean }) {
  const spec = FIELDS[kind];
  const [rows, setRows] = React.useState<Record<string, string>[]>(spec.rows ? [firstRow ?? {}] : []);
  const [result, setResult] = React.useState<CalcResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [savedId, setSavedId] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const formRef = React.useRef<HTMLFormElement>(null);
  // processo escolhido pela busca: liga o cálculo a ele e preenche o número e o autor
  const [kase, setKase] = React.useState({ id: initialCaseId ?? "", label: caseLabel ?? "", value: defaults?.processo ?? "" });
  const [manual, setManual] = React.useState(false);
  const caseId = kase.id || null;

  const payload = () => {
    const fd = new FormData(formRef.current!);
    const o: Record<string, unknown> = {};
    for (const f of spec.fields) o[f.name] = f.type === "check" ? fd.get(f.name) === "on" : String(fd.get(f.name) ?? "");
    if (spec.rows) o[spec.rows.key] = rows.map((r) => Object.fromEntries(spec.rows!.cols.map((c) => [c.name, (r[c.name] ?? "").toString()])));
    return o;
  };
  // o resultado vale só para os dados com que foi calculado: mudou um campo, fica desatualizado
  const version = React.useRef(0);
  const [stale, setStale] = React.useState(false);
  const [calculated, setCalculated] = React.useState<Record<string, unknown>>({});
  const dirty = React.useRef(false);
  useLeaveGuard(() => dirty.current);
  const changed = () => {
    version.current += 1;
    dirty.current = true;
    setStale(true);
    setSavedId(null);
  };

  const pickCase = (id: string, label: string, client?: { name: string } | null) => {
    // o rótulo é "título (número)"; o cálculo guarda o número, ou o título quando não há número
    setKase({ id, label, value: label.match(/\(([^()]*\d[^()]*)\)$/)?.[1] ?? label });
    const author = formRef.current?.elements.namedItem(kind === "JF_ATRASADOS" ? "autor" : "reclamante");
    if (client && author instanceof HTMLInputElement && !author.value) author.value = client.name;
    changed();
  };

  // "Salvo ✓" permanece enquanto nenhum campo mudar (changed() limpa), mesmo recalculando
  const run = () => start(async () => {
    const input = payload();
    const at = version.current;
    try {
      const r = await runCalcAction(kind, input);
      if (!r.ok) { setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível calcular."); setResult(null); }
      else { setError(null); setResult(r.data ?? null); setCalculated(input); setStale(at !== version.current); }
    } catch {
      setError("Não deu para calcular agora. Tente de novo.");
    }
  });
  const save = () => start(async () => {
    const at = version.current;
    try {
      const r = await saveCalcAction(kind, calculated, caseId);
      if (!r.ok) setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível salvar.");
      else { setError(null); setSavedId(r.data?.id ?? null); if (at === version.current) dirty.current = false; }
    } catch {
      setError("Não deu para salvar agora. Tente de novo.");
    }
  });
  const newDeadline = kind === "PRAZO" && canCreateDeadline && result && !stale ? deadlineLink(calculated, result, caseId) : null;

  return (
    <div className="space-y-5">
      {kase.id ? <Alert tone="info">O cálculo será salvo no processo: {kase.label}.</Alert> : null}
      <form ref={formRef} onChange={changed} onSubmit={(e) => { e.preventDefault(); run(); }} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {spec.fields.map((f) => (
            <Field key={f.name} label={f.label} htmlFor={`c-${f.name}`} hint={f.hint}>
              {f.name === "processo" ? (
                <div className="space-y-1">
                  {manual ? <Input id="c-processo" name="processo" /> : (
                    <>
                      <CasePicker id="c-processo" value={kase.id} label={kase.label} onChange={pickCase} />
                      <input type="hidden" name="processo" value={kase.value} />
                    </>
                  )}
                  {!kase.id ? <button type="button" className="cursor-pointer text-xs text-muted underline" onClick={() => setManual((v) => !v)}>{manual ? "Buscar nos processos cadastrados" : "Não está cadastrado? Digitar o número"}</button> : null}
                </div>
              ) : f.type === "select" ? (
                <Select id={`c-${f.name}`} name={f.name}>{f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
              ) : f.type === "check" ? (
                <label className="flex h-9 items-center gap-2 text-sm"><input id={`c-${f.name}`} type="checkbox" name={f.name} /> Sim</label>
              ) : (
                <Input id={`c-${f.name}`} name={f.name} type={f.type === "date" ? "date" : f.type === "number" ? "number" : "text"} inputMode={f.type === "money" ? "decimal" : undefined} defaultValue={f.name === "dataBase" ? today : defaults?.[f.name] || f.defaultValue} placeholder={f.type === "money" ? "0,00" : undefined} />
              )}
            </Field>
          ))}
        </div>
        {spec.rows ? (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted">{spec.rows.label}</p>
            {rows.map((r, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
                {spec.rows!.cols.map((c) => (
                  <Input key={c.name} aria-label={c.label} placeholder={c.label} type={c.type === "date" ? "date" : "text"} inputMode={c.type === "money" ? "decimal" : undefined} value={r[c.name] ?? ""} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, [c.name]: e.target.value } : x)))} />
                ))}
                <Button type="button" variant="ghost" size="sm" onClick={() => { if (rows.length > 1) { setRows((rs) => rs.filter((_, j) => j !== i)); changed(); } }} aria-label="Remover linha">Remover</Button>
              </div>
            ))}
            <Button type="button" variant="secondary" size="sm" onClick={() => { setRows((rs) => [...rs, {}]); changed(); }}>{spec.rows.add}</Button>
          </div>
        ) : null}
        {error ? <Alert tone="error">{error}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={newDeadline ? "secondary" : "primary"} loading={pending}>Calcular</Button>
          {newDeadline ? <Link href={newDeadline} data-leave-ok className={buttonVariants({})}>Criar prazo na agenda</Link> : null}
          {result && !stale ? <Button type="button" variant="secondary" onClick={save} loading={pending} disabled={Boolean(savedId)}>{savedId ? "Salvo ✓" : caseId ? "Salvar no processo" : "Salvar cálculo"}</Button> : null}
        </div>
      </form>
      {savedId ? <Alert tone="success">Cálculo salvo. <Link className="underline" href={`/calculos/${savedId}`}>Abrir e baixar a planilha</Link></Alert> : null}
      {result && stale ? <Alert tone="warning">Resultado desatualizado: os dados mudaram. Clique em “Calcular” de novo para poder salvar.</Alert> : null}
      {result ? <CalcResultView result={result} /> : null}
    </div>
  );
}
