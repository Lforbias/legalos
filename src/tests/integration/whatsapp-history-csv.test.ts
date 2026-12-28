import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { importHistoryCsv } from "@/server/services/whatsapp-history-import.service";
import { makeOrgWithOwner } from "./helpers";

const CSV = [
  "numero_escritorio;telefone;nome;data;direcao;mensagem",
  "71 3333-4444;71999990001;Joana;01/03/2025 09:00;recebida;Oi, doutora",
  "71 3333-4444;71999990001;Joana;01/03/2025 09:05;enviada;Olá, Joana!",
  ";71999990002;Pedro;02/03/2025 10:00;recebida;Sem número do escritório",
  "11 5555-6666;71999990003;Ana;03/03/2025 11:00;recebida;Número não cadastrado",
  "71 3333-4444;123;X;03/03/2025 11:00;recebida;telefone ruim",
].join("\n");

describe("importação de histórico do WhatsApp por CSV", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let primary: string, second: string, other: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("hist-a");
    B = await makeOrgWithOwner("hist-b");
    primary = (await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Principal", provider: "QR", riskAckAt: new Date(), qrPhone: "5571888887777", isPrimary: true } })).id;
    second = (await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Fixo", isPrimary: false, provider: "QR", riskAckAt: new Date(), qrPhone: "557133334444" } })).id;
    other = (await db.whatsappAccount.create({ data: { organizationId: B.org.id, label: "Outro", provider: "QR", riskAckAt: new Date(), qrPhone: "551155556666", isPrimary: true } })).id;
  });

  it("simula sem gravar e mostra o que será descartado", async () => {
    const r = await importHistoryCsv(A.ctx, { accountId: primary, csv: CSV, dryRun: true });
    expect(r).toMatchObject({ format: "legalos", total: 5, messages: { new: 3, existing: 0 }, unknownNumber: 1, unknownNumbers: ["551155556666"], contacts: 2, newConversations: 2, errorCount: 1 });
    expect(await db.whatsappMessage.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("grava cada linha no número certo, como histórico, e não duplica ao repetir", async () => {
    const r = await importHistoryCsv(A.ctx, { accountId: primary, csv: CSV, dryRun: false });
    expect(r).toMatchObject({ messages: { new: 3, existing: 0 }, unknownNumber: 1 });
    const joana = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: second, waId: "5571999990001" } }, include: { messages: { orderBy: { createdAt: "asc" } } } });
    expect(joana).toMatchObject({ contactName: "Joana", status: "CLOSED" });
    expect(joana.lastMessageAt?.toISOString()).toBe("2025-03-01T12:05:00.000Z");
    expect(joana.messages.map((m) => [m.direction, m.historical, m.body])).toEqual([["IN", true, "Oi, doutora"], ["OUT", true, "Olá, Joana!"]]);
    expect(await db.whatsappConversation.count({ where: { accountId: primary, waId: "5571999990002" } })).toBe(1);
    expect(await db.whatsappConversation.count({ where: { waId: "5571999990003" } })).toBe(0);
    // O número de outro escritório não é aceito como destino.
    expect(await db.whatsappMessage.count({ where: { organizationId: B.org.id } })).toBe(0);

    const again = await importHistoryCsv(A.ctx, { accountId: primary, csv: CSV, dryRun: false });
    expect(again).toMatchObject({ messages: { new: 0, existing: 3 } });
    expect(await db.whatsappMessage.count({ where: { organizationId: A.org.id } })).toBe(3);
  });

  it("não deixa importar em número de outro escritório nem sem permissão", async () => {
    await expect(importHistoryCsv(A.ctx, { accountId: other, csv: CSV, dryRun: true })).rejects.toBeInstanceOf(NotFoundError);
    const noPerm = { ...A.ctx, permissions: new Set<string>() } as unknown as typeof A.ctx;
    await expect(importHistoryCsv(noPerm, { accountId: primary, csv: CSV, dryRun: true })).rejects.toBeInstanceOf(ForbiddenError);
  });

  describe("relatórios do ChatGuru", () => {
    let C: Awaited<ReturnType<typeof makeOrgWithOwner>>;
    let main: string;
    beforeAll(async () => {
      C = await makeOrgWithOwner("guru");
      await db.user.update({ where: { id: C.owner.id }, data: { name: "Nicoli Ribeiro Santos" } });
      main = (await db.whatsappAccount.create({ data: { organizationId: C.org.id, label: "Principal", provider: "QR", riskAckAt: new Date(), qrPhone: "551122223333", isPrimary: true } })).id;
    });

    it("Chats cria conversas com etiquetas, sem duplicar ao repetir", async () => {
      const csv = "Nome,Whatsapp,Link,Tags,Cadastro,Data_Última_Msg\nJOANA TESTE,5511900000001,https://x/chats#1,TALITA-PREVIDENCIÁRIO,2025-01-27 15:51,2026-02-26 17:54\nPEDRO TESTE,5511900000002,https://x/chats#2,PREVIDENCIÁRIO,2024-07-30 09:54,2026-02-26 11:08";
      const sim = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: true });
      expect(sim).toMatchObject({ format: "chatguru_chats", contacts: 2, newConversations: 2, newLabels: ["TALITA", "PREVIDENCIÁRIO"], labelLinks: 3 });
      await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false });
      const joana = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: main, waId: "5511900000001" } }, include: { labels: { include: { label: true } } } });
      expect(joana).toMatchObject({ contactName: "JOANA TESTE", status: "CLOSED" });
      expect(joana.createdAt.toISOString()).toBe("2025-01-27T18:51:00.000Z");
      expect(joana.labels.map((l) => l.label.name).sort()).toEqual(["PREVIDENCIÁRIO", "TALITA"]);
      const again = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: true });
      expect(again).toMatchObject({ newConversations: 0, newLabels: [], labelLinks: 0 });
    });

    it("Mensagens: autor ligado ao usuário, robô como automática, falhas e grupos fora", async () => {
      const csv = [
        "Autor,Chat,Nº do Chat,Chat_ID,Tipo,Status,Criado em,Enviado em,Texto,Link,ID do Anúncio,ID do Clique",
        'Nicoli Ribeiro,JOANA TESTE,+55 (11) 900000001,abc,chat,Enviada,08-12-2026 10:00:00,08-12-2026 10:00:00,"""*Nicoli Ribeiro:* \nBom dia, Joana!""",,-,-',
        "N/D,JOANA TESTE,+55 (11) 900000001,abc,chat,Enviada,08-12-2026 10:01:00,08-12-2026 10:01:00,\"\"\"Lembrete automático\"\"\",,-,-",
        "Dra. Fulana,JOANA TESTE,+55 (11) 900000001,abc,audio,Enviada,08-12-2026 10:02:00,08-12-2026 10:02:00,,https://s3/x.ogg?sig=1,-,-",
        "Nicoli Ribeiro,JOANA TESTE,+55 (11) 900000001,abc,chat,Erro,08-12-2026 10:03:00,08-12-2026 10:03:00,\"\"\"falhou\"\"\",,-,-",
        "Nicoli Ribeiro,Grupo Adm,+1 (203) 630-27805510644,grp,chat,Enviada,08-12-2026 10:04:00,08-12-2026 10:04:00,\"\"\"no grupo\"\"\",,-,-",
      ].join("\n");
      const sim = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: true });
      expect(sim).toMatchObject({ format: "chatguru_mensagens", messages: { new: 3, existing: 0 }, unmatchedAuthors: ["Dra. Fulana"], errorCount: 0 });
      expect(Object.values(sim.skipped).reduce((a, b) => a + b, 0)).toBe(2);
      await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false });
      const msgs = await db.whatsappMessage.findMany({ where: { organizationId: C.org.id, direction: "OUT" }, orderBy: { createdAt: "asc" } });
      expect(msgs.map((m) => [m.type, m.body, m.authorId, m.automatic, m.historical])).toEqual([
        ["text", "*Nicoli Ribeiro:* \nBom dia, Joana!", C.owner.id, false, true],
        ["text", "Lembrete automático", null, true, true],
        ["audio", "[Áudio]", null, false, true],
      ]);
      expect(msgs[0]!.createdAt.toISOString()).toBe("2026-12-08T13:00:00.000Z"); // horário de Brasília
      expect((await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false })).messages).toEqual({ new: 0, existing: 3 });
    });

    it("Anotações viram notas internas (UTC, menções em @Nome, repetidas uma vez só)", async () => {
      const csv = [
        "Autor,Chat,Número,Anotação,Data de Cadastro",
        "Nicoli Ribeiro,JOANA TESTE,5511900000001,\"<span class='text-success' title='a@b.c'>Talita Silva</span> ligar, por favor\",10-09-2026 17:01:09",
        "Nicoli Ribeiro,JOANA TESTE,5511900000001,\"<span class='text-success' title='a@b.c'>Talita Silva</span> ligar, por favor\",10-09-2026 17:01:09",
        "Fulano Externo,PEDRO NOVO,5511900000009,Cliente ligou.,11-09-2026 12:00:00",
      ].join("\n");
      const sim = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: true });
      expect(sim).toMatchObject({ format: "chatguru_anotacoes", notes: { new: 2, existing: 0 }, newConversations: 1 });
      await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false });
      const notes = await db.whatsappMessage.findMany({ where: { organizationId: C.org.id, direction: "NOTE", historical: true }, orderBy: { createdAt: "asc" } });
      expect(notes.map((n) => [n.body, n.authorId, n.status])).toEqual([
        ["@Talita Silva ligar, por favor", C.owner.id, "NOTE"],
        ["Fulano Externo: Cliente ligou.", null, "NOTE"],
      ]);
      expect(notes[0]!.createdAt.toISOString()).toBe("2026-09-10T17:01:09.000Z");
      // A nota não vira a prévia da conversa.
      const pedro = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: main, waId: "5511900000009" } } });
      expect(pedro.lastPreview).toBeNull();
    });

    it("Chats Adicionados usa o Aparelho e descarta números não cadastrados", async () => {
      const csv = [
        "Aparelho,Usuário Delegado,Nome do Chat,Número WhatsApp,Status,Mensagem,Data Cadastro",
        "551122223333,Nicoli Ribeiro,MARIA ADD,11900000020,Adicionado,Boa tarde!,08-12-2026 19:41:24",
        "5511988887777,Nicoli Ribeiro,OUTRO APARELHO,11900000021,Adicionado,Oi,08-12-2026 19:42:00",
        "551122223333,Nicoli Ribeiro,ERRO,11900000022,Erro,Oi,08-12-2026 19:43:00",
      ].join("\n");
      const r = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false });
      expect(r).toMatchObject({ format: "chatguru_chats_adicionados", newConversations: 1, unknownNumber: 1, unknownNumbers: ["5511988887777"], messages: { new: 0, existing: 0 } });
      expect(await db.whatsappConversation.count({ where: { organizationId: C.org.id, waId: { in: ["5511900000021", "5511900000022"] } } })).toBe(0);
      const maria = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: main, waId: "5511900000020" } } });
      expect(maria.createdAt.toISOString()).toBe("2026-12-08T19:41:24.000Z");
    });

    it("mensagem com emoji no ponto de corte da prévia é gravada", async () => {
      const text = `${"x".repeat(119)}📌 depois`;
      const csv = `telefone;data;direcao;mensagem\n11900000077;01/01/2025 10:00;recebida;${text}`;
      const r = await importHistoryCsv(C.ctx, { accountId: main, csv, dryRun: false });
      expect(r).toMatchObject({ messages: { new: 1, existing: 0 }, errorCount: 0 });
      const conv = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: main, waId: "5511900000077" } } });
      expect(conv.lastPreview).toBe(`${"x".repeat(119)}📌`);
    });

    it("Diálogos e Acessos são reconhecidos e não importados", async () => {
      const d = await importHistoryCsv(C.ctx, { accountId: main, csv: "Diálogo,Chat,Número,Acionado Por,Data Acionado\nRobô,X,5511900000001,Mensagem,08-12-2026 22:14:01", dryRun: false });
      expect(d.format).toBe("chatguru_dialogos");
      expect(d.notImported).toBeTruthy();
      const a = await importHistoryCsv(C.ctx, { accountId: main, csv: "Nome do usuário,Email do usuário,Dispositivo,Ip,Data Acesso,Visto Última Vez,Total Tempo Logado\nX,x@y.z,chrome,1.1.1.1,09-09-2026 09:21:55,09-09-2026 16:12:01,6h", dryRun: false });
      expect(a.format).toBe("chatguru_acessos");
      expect(a.notImported).toBeTruthy();
    });
  });
});
