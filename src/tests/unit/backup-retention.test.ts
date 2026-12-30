import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.join(process.cwd(), "scripts/server/backup-retention.sh");
const SUFFIXES = [".dump.enc", ".files.tar.gz.enc", ".sha256"];

function makeDir(stamps: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bkp-"));
  for (const s of stamps) for (const x of SUFFIXES) fs.writeFileSync(path.join(dir, `legalos-${s}${x}`), "x");
  return dir;
}
const run = (dir: string, today: string, args: string[] = [], env: Record<string, string> = {}) =>
  execFileSync("bash", [SCRIPT, ...args, dir], { env: { PATH: process.env.PATH ?? "", BACKUP_TODAY: today, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
const stampsLeft = (dir: string) => [...new Set(fs.readdirSync(dir).filter((f) => f.startsWith("legalos-")).map((f) => f.slice(8, 23)))].sort();

const ALL = ["20261218-100000", "20261218-090000", "20261217-200000", "20261217-100000", "20261215-120000", "20261215-080000", "20261210-230000", "20261210-100000", "20261209-100000", "20261204-010834", "20261130-120000", "20261128-120000", "20261101-120000", "20261020-120000"];

describe("retenção de backups do servidor", () => {
  it("3 dias inteiros, 1 por dia até 14 dias, 1 por semana até 8 semanas, o resto sai", () => {
    const dir = makeDir(ALL);
    const out = run(dir, "20261218");
    const left = stampsLeft(dir);
    expect(left).toEqual(ALL.filter((s) => !["20261210-100000", "20261130-120000", "20261020-120000"].includes(s)).sort());
    expect(out).toContain("APAGAR   legalos-20261210-100000");
    expect(out).toContain("mantidos=11 apagados=3");
  });

  it("apaga o conjunto inteiro (banco, documentos e manifesto) e nada além disso", () => {
    const dir = makeDir(["20261218-100000", "20261201-100000", "20261201-090000", "20261001-100000"]);
    fs.writeFileSync(path.join(dir, "outro-arquivo.txt"), "fica");
    fs.writeFileSync(path.join(dir, ".backup.lock"), "");
    run(dir, "20261218");
    expect(fs.readdirSync(dir).sort()).toEqual(
      [".backup.lock", "outro-arquivo.txt", ...["20261218-100000", "20261201-100000"].flatMap((s) => SUFFIXES.map((x) => `legalos-${s}${x}`))].sort(),
    );
  });

  it("simulação (--dry-run) lista mas não apaga", () => {
    const dir = makeDir(ALL);
    const before = fs.readdirSync(dir).length;
    const out = run(dir, "20261218", ["--dry-run"]);
    expect(out).toContain("simulação");
    expect(fs.readdirSync(dir).length).toBe(before);
  });

  it("o mais recente nunca é apagado, mesmo que seja antigo", () => {
    const dir = makeDir(["20260101-100000", "20260101-090000"]);
    run(dir, "20261218");
    expect(stampsLeft(dir)).toEqual(["20260101-100000"]);
  });

  it("muitos backups no mesmo dia: dentro dos últimos 3 dias ficam todos; depois só o último", () => {
    const sameDay = (d: string) => Array.from({ length: 17 }, (_, i) => `${d}-${String(i + 1).padStart(2, "0")}0000`);
    const dir = makeDir([...sameDay("20261218"), ...sameDay("20261210")]);
    run(dir, "20261218");
    const left = stampsLeft(dir);
    expect(left.filter((s) => s.startsWith("20261218"))).toHaveLength(17);
    expect(left.filter((s) => s.startsWith("20261210"))).toEqual(["20261210-170000"]);
  });

  it("virada de mês e de ano contam os dias corretamente", () => {
    const dir = makeDir(["20270102-100000", "20261231-100000", "20261231-090000", "20261220-100000"]);
    run(dir, "20270102");
    expect(stampsLeft(dir)).toEqual(["20261220-100000", "20261231-090000", "20261231-100000", "20270102-100000"]); // 31/12 está a 2 dias: fica inteiro
    const dir2 = makeDir(["20270110-100000", "20261231-100000", "20261231-090000"]);
    run(dir2, "20270110"); // 31/12 está a 10 dias: só o último do dia
    expect(stampsLeft(dir2)).toEqual(["20261231-100000", "20270110-100000"]);
  });

  it("limites configuráveis e validação de valores", () => {
    const dir = makeDir(["20261218-100000", "20261216-100000", "20261215-100000"]);
    run(dir, "20261218", [], { BACKUP_KEEP_DAYS: "2", BACKUP_KEEP_RECENT_DAYS: "0", BACKUP_KEEP_WEEKS: "0" });
    expect(stampsLeft(dir)).toEqual(["20261216-100000", "20261218-100000"]);
    expect(() => run(dir, "20261218", [], { BACKUP_KEEP_DAYS: "abc" })).toThrow();
    expect(() => execFileSync("bash", [SCRIPT, "/pasta/que/nao/existe"], { stdio: "pipe" })).toThrow();
  });

  it("pasta vazia não dá erro", () => {
    const dir = makeDir([]);
    expect(run(dir, "20261218")).toContain("mantidos=0 apagados=0");
  });

  it("sem espaço: só apaga além das regras o que o rclone confere no remoto, e nunca o mais recente", () => {
    const dir = makeDir(["20261218-100000", "20261218-090000", "20261218-080000"]);
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"));
    // rclone de mentira: só o conjunto das 09h e o mais recente "estão no remoto"; df de mentira: disco sempre cheio
    fs.writeFileSync(path.join(bin, "rclone"), '#!/bin/sh\ncase "$*" in *20261218-090000*|*20261218-100000*) exit 0;; esac\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "df"), "#!/bin/sh\necho cabecalho\necho 'd 1 1 10 1% /'\n", { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, BACKUP_NEED_FREE_KB: "1000" };
    run(dir, "20261218", [], env); // sem remoto: nada sai
    expect(stampsLeft(dir)).toHaveLength(3);
    const out = run(dir, "20261218", [], { ...env, BACKUP_RCLONE_REMOTE: "r:x" });
    expect(stampsLeft(dir)).toEqual(["20261218-080000", "20261218-100000"]);
    expect(out).toContain("mantidos=2 apagados=1");
  });
});
