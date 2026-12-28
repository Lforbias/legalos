import { describe, expect, it } from "vitest";
import { courtStatus, diaryState, syncModeOf } from "@/modules/court-catalog/court-status";
import type { LinkAccessRow, LinkCourtRow } from "@/server/services/court-linkage.service";

const env = { enabled: true, hasPjeIdentity: true, hasDjen: true, uncovered: {} };
const access = (over: Partial<LinkAccessRow> = {}): LinkAccessRow => ({ id: "a1", label: "TRT2 · 1º grau", system: "pje", target: "trt2-1g", enabled: true, status: "CONNECTED", statusMessage: null, lastLoginAt: null, lastSyncAt: null, mine: true, ownerName: "Ana Teste", ...over });
const row = (over: Partial<LinkCourtRow> = {}): LinkCourtRow => ({
  court: "TRT2", cases: 2, monitored: 2, synced: 2, syncedRecently: 2, failed: 0, never: 0, stale: 0, automation: "acervo", inProgress: false,
  connectors: [{ system: "pje", degree: "1", label: "" }, { system: "pje", degree: "2", label: "" }],
  accesses: [access()], lastJob: null, diagnosis: { tone: "ok", title: "Vinculação funcionando", detail: "2 de 2." }, problemCases: [], ...over,
});

describe("estado do tribunal na tela", () => {
  it("tribunal sem robô fica só pelo Diário, sem botão", () => {
    expect(courtStatus(row({ automation: "none", connectors: [], accesses: [] }), env)).toMatchObject({ group: "djen", badge: "Só pelo Diário", action: null });
  });
  it("sem acesso: um clique com credencial do PJe, formulário sem ela", () => {
    expect(courtStatus(row({ accesses: [] }), env).action).toEqual({ kind: "enable", label: "Ligar 1º e 2º grau", targets: ["trt2-1g", "trt2-2g"] });
    expect(courtStatus(row({ accesses: [] }), { ...env, hasPjeIdentity: false }).action).toMatchObject({ kind: "configure", href: "/escritorio/juridico/fontes?aba=acessos&tribunal=TRT2" });
    expect(courtStatus(row({ accesses: [] }), { ...env, enabled: false }).action).toBeNull();
  });
  it("teste ou importação em andamento não aparece como erro, mesmo com diagnóstico antigo", () => {
    const old = { tone: "error" as const, title: "Login não validado", detail: "x" };
    expect(courtStatus(row({ accesses: [access({ status: "CONNECTING" })], diagnosis: old }), env)).toMatchObject({ group: "progress", badge: "Testando o acesso", action: null });
    expect(courtStatus(row({ accesses: [access({ status: "SYNCING" })], diagnosis: old }), env).badge).toBe("Buscando processos");
  });
  it("um acesso recusado vale mais que outro bom, e só o dono recebe o botão de corrigir", () => {
    const bad = access({ id: "a2", status: "NEEDS_ACTION", target: "trt2-2g" });
    expect(courtStatus(row({ accesses: [access(), bad] }), env)).toMatchObject({ badge: "Não entrou", action: { kind: "fix", href: "/escritorio/juridico/fontes?aba=acessos&editar=pje-portal:trt2-2g" } });
    const other = courtStatus(row({ accesses: [{ ...bad, mine: false }] }), env);
    expect(other.action).toBeNull();
    expect(other.text).toContain("Ana Teste");
  });
  it("desligado oferece religar", () => {
    expect(courtStatus(row({ accesses: [access({ enabled: false })] }), env)).toMatchObject({ badge: "Desligado", action: { kind: "reconnect" } });
  });
  it("conectado sem busca oferece buscar; com falha, ver os processos; tudo certo, nada", () => {
    expect(courtStatus(row({ synced: 0, never: 2 }), env)).toMatchObject({ badge: "Pronto para buscar", action: { kind: "sync", mode: "pje-acervo" } });
    expect(courtStatus(row({ failed: 1 }), env)).toMatchObject({ badge: "Parcial", action: { kind: "see" } });
    expect(courtStatus(row(), env)).toMatchObject({ group: "ok", badge: "Funcionando", action: null });
  });
  it("tribunal que só confirma o login não promete busca", () => {
    const st = courtStatus(row({ court: "TRF3", automation: "login", never: 2, accesses: [access({ target: "trf3-1g" })] }), env);
    expect(st).toMatchObject({ group: "djen", badge: "Acesso confirmado", action: null });
  });
  it("e-SAJ não conta como acesso do TJSP", () => {
    const st = courtStatus(row({ court: "TJSP", automation: "eproc", connectors: [{ system: "eproc", degree: "1", label: "" }], accesses: [access({ system: "esaj", target: "tjsp" })] }), env);
    expect(st).toMatchObject({ badge: "Falta ligar", action: { kind: "configure" } });
  });
  it("sem OAB cadastrada, o que seria só pelo Diário vira Sem fonte", () => {
    const noOab = { ...env, hasDjen: false, uncovered: { TRT2: 2 } };
    for (const r of [row({ automation: "none", connectors: [], accesses: [] }), row({ accesses: [] })]) {
      expect(courtStatus(r, { ...noOab, enabled: false })).toMatchObject({ group: "resolve", badge: "Sem fonte", action: { label: "Cadastrar OAB", href: "/integracoes" } });
    }
    expect(courtStatus(row(), noOab).badge).toBe("Funcionando");
  });
  it("N1: Diário que nunca rodou não é 'Rodando'", () => {
    expect(diaryState({ djenMonitors: 1, djenStalled: [], djenPending: ["OAB nova"] })).toMatchObject({ tone: "warn", value: "Aguardando primeira busca" });
    expect(diaryState({ djenMonitors: 1, djenStalled: [], djenPending: [] })).toMatchObject({ tone: "ok", value: "Rodando" });
  });
  it("N2: só diz 'Só pelo Diário' quando o Diário cobre os processos do tribunal", () => {
    const r = row({ automation: "none", connectors: [], accesses: [] });
    expect(courtStatus(r, env).badge).toBe("Só pelo Diário");
    expect(courtStatus(r, { ...env, uncovered: { TRT2: 2 } })).toMatchObject({ group: "resolve", badge: "Sem fonte", action: { label: "Ver o Diário" } });
  });
  it("escolhe a ação de busca de cada acesso", () => {
    expect(syncModeOf("TJSP", { system: "eproc-portal", target: "tjsp-1g" }, 0)).toBe("eproc-import");
    expect(syncModeOf("TJMG", { system: "eproc-portal", target: "tjmg-1g" }, 3)).toBe("eproc-batch");
    expect(syncModeOf("TJRS", { system: "eproc-portal", target: "tjrs-1g" }, 3)).toBeNull();
    expect(syncModeOf("TJES", { system: "pje", target: "tjes-1g" }, 3)).toBeNull();
  });
});
