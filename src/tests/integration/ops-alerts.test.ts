import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sent: { to: string; subject: string; text: string }[] = [];
const mail = { delivers: true, ok: true };
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...await load<typeof import("@/lib/mail/mailer")>(),
  getMailer: () => ({ name: "fake", delivers: mail.delivers, send: async () => {} }),
  sendMailSafe: async (m: { to: string; subject: string; text: string }) => {
    if (mail.ok) sent.push(m);
    return { delivered: mail.ok };
  },
}));

import { db } from "@/lib/db/client";
import { recordAppError, JOBS } from "@/server/job-runs";
import { runOpsAlerts, SCHEDULED_JOBS } from "@/server/services/ops-alerts.service";
import { makeUser } from "./helpers";

const MIN = 60_000;
const T0 = new Date("2026-12-22T12:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * MIN);
const ran = (job: string, when: Date, status = "OK", summary?: object) => db.jobRun.create({ data: { job, status, startedAt: when, summary } });
const allOk = async (when: Date) => { for (const job of SCHEDULED_JOBS) await ran(job, when); };

describe("aviso ao dono", () => {
  let admin: string;
  beforeAll(async () => {
    const u = await makeUser("ops-admin");
    admin = u.email;
    await db.platformAdmin.create({ data: { userId: u.id } });
  });
  beforeEach(async () => {
    sent.length = 0;
    mail.delivers = mail.ok = true;
    await db.opsAlert.deleteMany();
    await db.jobRun.deleteMany();
    await db.appError.deleteMany();
    await db.mailOutbox.deleteMany();
    // o banco é compartilhado entre os arquivos: monitores antigos de outros testes contariam como Diário parado
    await db.djenMonitor.updateMany({ data: { enabled: false } });
  });
  const mine = () => sent.filter((m) => m.to === admin);

  it("avisa a falha uma vez, sem a mensagem do erro, e avisa quando normaliza", async () => {
    await allOk(T0);
    await db.jobRun.create({ data: { job: "mail", status: "ERROR", startedAt: at(1), error: "falha do cliente Fulano" } });
    expect((await runOpsAlerts(at(2))).alerted).toBe(1);
    expect((await runOpsAlerts(at(7))).alerted).toBe(0);
    expect(mine()).toHaveLength(1);
    expect(mine()[0]!.text).toContain("Fila de e-mails: falhou");
    expect(mine()[0]!.text).toContain("não responda");
    expect(mine()[0]!.text).not.toContain("Fulano");

    await allOk(at(20));
    expect((await runOpsAlerts(at(21))).recovered).toBe(0); // ainda na janela de silêncio
    expect((await runOpsAlerts(at(24))).recovered).toBe(1);
    await runOpsAlerts(at(25));
    expect(mine()).toHaveLength(2);
    expect(mine()[1]!.subject).toContain("Normalizado");
    expect(mine()[1]!.text).toContain("- Fila de e-mails\n");
  });

  it("aponta rotina atrasada, travada e a que nunca rodou (só depois da folga)", async () => {
    await ran("ops-alerts", at(0));
    expect((await runOpsAlerts(at(1))).open).toBe(0);
    await allOk(at(100));
    await db.jobRun.deleteMany({ where: { job: { in: ["drive", "djen", "billing"] } } });
    await ran("drive", at(40));
    await ran("djen", at(70), "RUNNING");
    await runOpsAlerts(at(101));
    const labels = (await db.opsAlert.findMany()).map((a) => a.label).join("|");
    expect(labels).toContain("Google Drive: atrasada");
    expect(labels).toContain("Captura do DJEN: começou e não terminou");
    expect(labels).not.toContain("assinaturas"); // ainda dentro da folga de quem roda de hora em hora
    await runOpsAlerts(at(200));
    expect((await db.opsAlert.findUnique({ where: { key: "rotina:billing" } }))?.label).toContain("não rodou");
  });

  it("baixa com falha e item preso", async () => {
    const now = new Date();
    await allOk(now);
    await db.jobRun.deleteMany({ where: { job: "pix-itau" } });
    await ran("pix-itau", now, "OK", { errors: 2 });
    await recordAppError("baixa:asaas", new Error("x"));
    await db.mailOutbox.create({ data: { kind: "t", toEmail: "cliente@exemplo.com", subject: "s", textBody: "b", status: "FAILED" } });
    await runOpsAlerts(new Date());
    expect(mine()[0]!.text).toContain("baixa/conferência");
    expect(mine()[0]!.text).toContain("Asaas");
    expect(mine()[0]!.text).toContain("desistiram de ser enviados (1)");
    expect(mine()[0]!.text).not.toContain("cliente@");
  });

  it("sem entrega de e-mail nada é marcado como avisado; tenta de novo depois", async () => {
    await allOk(T0);
    await ran("mail", at(1), "ERROR");
    mail.delivers = false;
    expect((await runOpsAlerts(at(2))).skipped).toBe(true);
    mail.delivers = true;
    mail.ok = false;
    expect((await runOpsAlerts(at(3))).alerted).toBe(0);
    mail.ok = true;
    expect((await runOpsAlerts(at(4))).alerted).toBe(1);
    // normalização que não sai também volta a ser tentada
    await allOk(at(20));
    mail.ok = false;
    await runOpsAlerts(at(25));
    mail.ok = true;
    expect((await runOpsAlerts(at(26))).recovered).toBe(1);
  });

  it("aponta DataJud com a maioria das consultas falhando e robô sem sinal de vida", async () => {
    await allOk(T0);
    await ran("datajud", at(1), "OK", { ok: 1, partial: 0, failed: 4 });
    await ran("robot-heartbeat", at(-30));
    vi.stubEnv("EVOLUTION_PJE_LOGIN_ENABLED", "1");
    await runOpsAlerts(at(2));
    vi.unstubAllEnvs();
    expect((await db.opsAlert.findMany()).map((a) => a.key).sort()).toEqual(["datajud:falhando", "robo:parado"]);
  });

  it("DataJud: rodada vazia depois de uma falha não fecha o alerta", async () => {
    await allOk(T0);
    await ran("datajud", at(1), "ERROR");
    await ran("datajud", at(6), "OK", { selected: 0, ok: 0, partial: 0, failed: 0 });
    await runOpsAlerts(at(7));
    expect((await db.opsAlert.findMany()).map((a) => a.key)).toEqual(["rotina:datajud"]);
  });

  it("cobra exatamente as rotinas que o agendador instala", () => {
    const installed = [...readFileSync("scripts/server/install-cron.sh", "utf8").matchAll(/cron-call\.sh ([a-z-]+)$/gm)].map((m) => m[1]!);
    expect(installed).toContain("ops-alerts");
    const call = readFileSync("scripts/server/cron-call.sh", "utf8");
    const accepted = /case "\$job" in ([a-z|-]+)\)/.exec(call)![1]!.split("|");
    for (const j of installed) expect(accepted).toContain(j);
    const expected = installed.filter((j) => j in JOBS && j !== "ops-alerts").concat("itau-statement");
    expect([...SCHEDULED_JOBS].sort()).toEqual(expected.sort());
  });
});
