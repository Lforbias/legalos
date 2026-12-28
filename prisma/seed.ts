/**
 * Dados de DEMONSTRAÇÃO — somente para desenvolvimento local, executados explicitamente (npm run db:seed).
 * Todos os nomes são fictícios. Recusa rodar em produção. Idempotente.
 */
import "../scripts/load-env";
import { db } from "../src/lib/db/client";
import { registerUser } from "../src/server/services/auth.service";
import { createOrganization } from "../src/server/services/organization.service";
import { resolveTenantContext } from "../src/server/services/tenant.service";
import { createInvitation, acceptInvitation } from "../src/server/services/invitation.service";
import { createClient } from "../src/server/services/client.service";
import { createCase, setCaseAcervo } from "../src/server/services/case.service";
import { computeCnjCheck } from "../src/lib/validation/br-documents";
import { contentHash } from "../src/lib/notices/parse";
import { SYSTEM_ROLES } from "../src/lib/permissions/roles";

if (process.env.NODE_ENV === "production") {
  console.error("Recusado: o seed de demonstração não roda em produção.");
  process.exit(1);
}

const meta = { ipAddress: "127.0.0.1", userAgent: "seed", correlationId: "seed" };
const PASSWORD = "DemoSenha123";

async function ensureUser(name: string, email: string) {
  const existing = await db.user.findUnique({ where: { email } });
  if (existing) return existing;
  await registerUser({ name, email, password: PASSWORD }, meta);
  return db.user.findUniqueOrThrow({ where: { email } });
}

const emptyClient = {
  document: "", tradeName: "", email: "", phone: "", birthDate: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "",
  addressDistrict: "", addressCity: "", addressState: "",
};
const emptyCase = {
  status: "ACTIVE" as const, legacyNumber: "", area: "Cível", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", phase: "", distributedAt: "", confidential: false,
  notes: "", responsibleId: "", clientRole: "PLAINTIFF" as const,
};

/** Clientes e processos FICTÍCIOS (CPF/CNPJ/CNJ apenas formalmente válidos, sem relação com pessoas reais). Idempotente. */
async function seedLegalData(ctx: NonNullable<Awaited<ReturnType<typeof resolveTenantContext>>>) {
  const orgId = ctx.organizationId;
  const clientOnce = async (input: Parameters<typeof createClient>[1]) => {
    const found = await db.client.findFirst({ where: { organizationId: orgId, name: input.name, deletedAt: null } });
    return found ?? createClient(ctx, input);
  };
  const caseOnce = async (input: Parameters<typeof createCase>[1]) => {
    const found = await db.case.findFirst({ where: { organizationId: orgId, number: input.number ? input.number : undefined, title: input.title, deletedAt: null } });
    return found ?? createCase(ctx, input);
  };
  const maria = await clientOnce({ ...emptyClient, type: "PERSON", status: "ACTIVE", name: "Maria Exemplo da Silva", document: "529.982.247-25", tags: "demonstração, consumidor" });
  const empresa = await clientOnce({ ...emptyClient, type: "COMPANY", status: "ACTIVE", name: "Comércio Exemplo Ltda.", tradeName: "Loja Exemplo", document: "11.222.333/0001-81", tags: "demonstração, empresarial" });
  await clientOnce({ ...emptyClient, type: "PERSON", status: "PROSPECT", name: "João Prospecto Fictício", tags: "demonstração" });
  const number = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin: "0100" })}.2025.8.26.0100`;
  const archivedLoanCase = await caseOnce({ ...emptyCase, number: number("0000101"), title: "Maria Exemplo vs Banco Exemplo — revisão de empréstimo (fictício)", subject: "Empréstimo consignado", phase: "Decisão", court: "TJSP", courtState: "SP", clientId: maria.id });
  const archivedContractCase = await caseOnce({ ...emptyCase, number: number("0000102"), title: "Comércio Exemplo vs Fornecedor Modelo — cobrança (fictício)", subject: "Cobrança contratual", phase: "Sentença", area: "Empresarial", clientId: empresa.id, clientRole: "PLAINTIFF" });
  // O seed local inclui exemplos no acervo para permitir revisar essa tela sem dados de clientes reais.
  await setCaseAcervo(ctx, archivedLoanCase.id, true);
  await setCaseAcervo(ctx, archivedContractCase.id, true);

  const inboxExamples = [
    { key: "legalmail-preview-loan", caseRecord: archivedLoanCase, title: "Decisão — empréstimo consignado", kind: "DECISAO" as const, text: "Demonstração fictícia: decisão publicada para o processo de revisão de empréstimo consignado. Não representa comunicação de tribunal real.", receivedAt: new Date("2026-11-25T00:00:00.000Z") },
    { key: "legalmail-preview-contract", caseRecord: archivedContractCase, title: "Intimação — cobrança contratual", kind: "INTIMACAO" as const, text: "Demonstração fictícia: intimação recebida para o processo de cobrança contratual. Não representa comunicação de tribunal real.", receivedAt: new Date("2026-11-26T00:00:00.000Z") },
  ];
  for (const example of inboxExamples) {
    const externalKey = example.key;
    const existing = await db.courtNotice.findFirst({ where: { organizationId: orgId, externalKey }, select: { id: true } });
    if (existing) continue;
    await db.courtNotice.create({
      data: {
        organizationId: orgId,
        source: "IMPORTED",
        status: "NEW",
        kind: example.kind,
        title: example.title,
        content: example.text,
        contentHash: contentHash(example.text),
        caseNumber: example.caseRecord.number,
        court: "TJSP",
        receivedAt: example.receivedAt,
        caseId: example.caseRecord.id,
        externalKey,
        sourceSystem: "LEGALMAIL",
        originKind: "IMPORT",
        caseMatchState: "LINKED",
        capturedAt: new Date(),
        createdById: ctx.userId,
      },
    });
  }
}

async function main() {
  const owner = await ensureUser("Helena Demonstração", "demo@legalos.local");
  let org = await db.organization.findFirst({ where: { createdById: owner.id, name: "Escritório Demonstração (dados fictícios)", deletedAt: null, suspendedAt: null } });
  if (!org) org = await createOrganization(owner.id, { name: "Escritório Demonstração (dados fictícios)", timezone: "America/Sao_Paulo" }, meta);
  const ownerRoleDefinition = SYSTEM_ROLES.find((role) => role.key === "OWNER");
  if (!ownerRoleDefinition) throw new Error("Perfil OWNER não definido.");
  const ownerRole = await db.role.upsert({
    where: { organizationId_key: { organizationId: org.id, key: "OWNER" } },
    create: { organizationId: org.id, key: ownerRoleDefinition.key, name: ownerRoleDefinition.name, description: ownerRoleDefinition.description, permissions: ownerRoleDefinition.permissions, isSystem: true },
    update: { name: ownerRoleDefinition.name, description: ownerRoleDefinition.description, permissions: ownerRoleDefinition.permissions, isSystem: true },
  });
  await db.membership.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId: owner.id } },
    create: { organizationId: org.id, userId: owner.id, roleId: ownerRole.id, status: "ACTIVE" },
    update: { roleId: ownerRole.id, status: "ACTIVE" },
  });
  const ctx = await resolveTenantContext(owner.id, org.id, meta);
  if (!ctx) throw new Error("Contexto não resolvido.");

  const people: [string, string, string][] = [
    ["Rafael Advogado Exemplo", "advogado@legalos.local", "LAWYER"],
    ["Marina Controladoria Exemplo", "controladoria@legalos.local", "CONTROLLER"],
    ["Paulo Financeiro Exemplo", "financeiro@legalos.local", "FINANCE"],
    ["Bia Estagiária Exemplo", "estagio@legalos.local", "ASSISTANT"],
  ];
  for (const [name, email, roleKey] of people) {
    const user = await ensureUser(name, email);
    const already = await db.membership.findUnique({ where: { organizationId_userId: { organizationId: org.id, userId: user.id } } });
    if (already) continue;
    const role = await db.role.findFirstOrThrow({ where: { organizationId: org.id, key: roleKey } });
    const { link } = await createInvitation(ctx, { email, roleId: role.id });
    await acceptInvitation(user.id, new URL(link).searchParams.get("token") as string, meta);
  }
  await seedLegalData(ctx);
  console.log("Seed concluído.\n  Login: demo@legalos.local\n  Senha: " + PASSWORD + "\n  Se esta conta tiver MFA, conclua o segundo fator normalmente.\n  (dados fictícios; apenas desenvolvimento)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
