/**
 * Plano de contas padrão para escritório de advocacia + regras puras de mapeamento (sem banco).
 * Códigos fixos (1.1.1, 4.1.1…) são o contrato com o razão: o serviço procura as contas por código.
 */
import type { LedgerAccountType } from "@prisma/client";

export type ChartDef = { code: string; name: string; type: LedgerAccountType; synthetic?: boolean; thirdParty?: boolean };

export const CODE = {
  BANKS: "1.1.1",
  THIRD_PARTY_BANK: "1.1.2",
  FEES_RECEIVABLE: "1.1.3",
  REIMBURSABLE: "1.1.4",
  PAYABLES: "2.1.1",
  THIRD_PARTY_LIABILITY: "2.1.2",
  TAXES_PAYABLE: "2.1.3",
  PAYROLL_PAYABLE: "2.1.4",
  CAPITAL: "3.1",
  RETAINED: "3.2",
  DISTRIBUTION: "3.3",
  OPENING_BALANCES: "3.4",
  FEE_CONTRACT: "4.1.1",
  FEE_SUCCESS: "4.1.2",
  FEE_SUCUMBENCIA: "4.1.3",
  OTHER_REVENUE: "4.1.9",
  PAYROLL: "5.1.1",
  PROLABORE: "5.1.2",
  RENT: "5.1.3",
  SOFTWARE: "5.1.4",
  MARKETING: "5.1.5",
  COURT_COSTS: "5.1.6",
  SERVICES: "5.1.7",
  TAXES: "5.1.8",
  BANK_FEES: "5.1.9",
  OTHER_EXPENSE: "5.1.99",
} as const;

export const DEFAULT_CHART: ChartDef[] = [
  { code: "1", name: "ATIVO", type: "ASSET", synthetic: true },
  { code: "1.1", name: "Ativo circulante", type: "ASSET", synthetic: true },
  { code: CODE.BANKS, name: "Bancos e caixa do escritório", type: "ASSET", synthetic: true },
  { code: CODE.THIRD_PARTY_BANK, name: "Conta de terceiros (dinheiro de clientes)", type: "ASSET", thirdParty: true },
  { code: CODE.FEES_RECEIVABLE, name: "Honorários e valores a receber", type: "ASSET" },
  { code: CODE.REIMBURSABLE, name: "Custas e despesas a reembolsar", type: "ASSET" },
  { code: "2", name: "PASSIVO", type: "LIABILITY", synthetic: true },
  { code: "2.1", name: "Passivo circulante", type: "LIABILITY", synthetic: true },
  { code: CODE.PAYABLES, name: "Fornecedores e contas a pagar", type: "LIABILITY" },
  { code: CODE.THIRD_PARTY_LIABILITY, name: "Obrigações com terceiros (valores de clientes)", type: "LIABILITY", thirdParty: true },
  { code: CODE.TAXES_PAYABLE, name: "Impostos a recolher", type: "LIABILITY" },
  { code: CODE.PAYROLL_PAYABLE, name: "Obrigações trabalhistas e pró-labore", type: "LIABILITY" },
  { code: "3", name: "PATRIMÔNIO LÍQUIDO", type: "EQUITY", synthetic: true },
  { code: CODE.CAPITAL, name: "Capital social", type: "EQUITY" },
  { code: CODE.RETAINED, name: "Lucros ou prejuízos acumulados", type: "EQUITY" },
  { code: CODE.DISTRIBUTION, name: "Distribuição de lucros", type: "EQUITY" },
  { code: CODE.OPENING_BALANCES, name: "Saldos de abertura", type: "EQUITY" },
  { code: "4", name: "RECEITAS", type: "REVENUE", synthetic: true },
  { code: "4.1", name: "Receita operacional", type: "REVENUE", synthetic: true },
  { code: CODE.FEE_CONTRACT, name: "Honorários contratuais", type: "REVENUE" },
  { code: CODE.FEE_SUCCESS, name: "Honorários de êxito", type: "REVENUE" },
  { code: CODE.FEE_SUCUMBENCIA, name: "Honorários de sucumbência", type: "REVENUE" },
  { code: CODE.OTHER_REVENUE, name: "Outras receitas", type: "REVENUE" },
  { code: "5", name: "DESPESAS", type: "EXPENSE", synthetic: true },
  { code: "5.1", name: "Despesas operacionais", type: "EXPENSE", synthetic: true },
  { code: CODE.PAYROLL, name: "Pessoal e encargos", type: "EXPENSE" },
  { code: CODE.PROLABORE, name: "Pró-labore", type: "EXPENSE" },
  { code: CODE.RENT, name: "Aluguel, condomínio e utilidades", type: "EXPENSE" },
  { code: CODE.SOFTWARE, name: "Software, sistemas e tecnologia", type: "EXPENSE" },
  { code: CODE.MARKETING, name: "Marketing e publicidade", type: "EXPENSE" },
  { code: CODE.COURT_COSTS, name: "Custas e despesas processuais", type: "EXPENSE" },
  { code: CODE.SERVICES, name: "Serviços de terceiros e correspondentes", type: "EXPENSE" },
  { code: CODE.TAXES, name: "Impostos e taxas", type: "EXPENSE" },
  { code: CODE.BANK_FEES, name: "Tarifas bancárias e financeiras", type: "EXPENSE" },
  { code: CODE.OTHER_EXPENSE, name: "Outras despesas", type: "EXPENSE" },
];

/** Código das contas por banco: 1.1.1.01, 1.1.1.02… (a ordem é a de criação). */
export const bankChildCode = (n: number) => `${CODE.BANKS}.${String(n).padStart(2, "0")}`;

/** Natureza: ativo e despesa crescem a débito; passivo, patrimônio e receita crescem a crédito. */
export const isDebitNature = (t: LedgerAccountType) => t === "ASSET" || t === "EXPENSE";

/** Saldo com o sinal da natureza da conta (positivo = saldo "normal"). */
export function naturalBalance(t: LedgerAccountType, debit: bigint, credit: bigint): bigint {
  return isDebitNature(t) ? debit - credit : credit - debit;
}

export const normalizeText = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

const has = (name: string, words: RegExp) => words.test(normalizeText(name));

/** Conta de despesa sugerida pelo nome da categoria (usada quando a categoria não tem conta contábil definida). */
export function expenseCodeForCategory(categoryName: string | null | undefined): string {
  const n = categoryName ?? "";
  if (!n) return CODE.OTHER_EXPENSE;
  if (has(n, /pro ?labore|prolabore/)) return CODE.PROLABORE;
  if (has(n, /salari|folha|pessoal|encargo|fgts|inss|ferias|13o|decimo|estagi|vale (transporte|refeicao|alimentacao)|beneficio/)) return CODE.PAYROLL;
  if (has(n, /alugue|condominio|iptu|energia|luz|agua|telefon|internet|limpeza/)) return CODE.RENT;
  if (has(n, /software|sistema|assinatura|licen|nuvem|cloud|hospedagem|dominio|tecnologia|tecnico/)) return CODE.SOFTWARE;
  if (has(n, /marketing|anuncio|publicidade|trafego|midia|site/)) return CODE.MARKETING;
  if (has(n, /custas|pericia|diligencia|emolument|cartorio|despesa processual|deposito recursal|honorario pericial|autentic/)) return CODE.COURT_COSTS;
  if (has(n, /contador|contabil|correspondente|terceiro|consultoria|prestador|servico/)) return CODE.SERVICES;
  if (has(n, /imposto|\bdas\b|\biss\b|tributo|darf|taxa|\boab\b|anuidade|inss patronal/)) return CODE.TAXES;
  if (has(n, /tarifa|banco|bancari|iof|juros|multa/)) return CODE.BANK_FEES;
  return CODE.OTHER_EXPENSE;
}

/** Conta de receita: pelo nome da categoria e, na falta, pelo tipo do lançamento (FEE = honorários contratuais). */
export function revenueCodeFor(categoryName: string | null | undefined, entryType: "FEE" | "EXPENSE" | "OTHER"): string {
  const n = categoryName ?? "";
  if (has(n, /exito|êxito/)) return CODE.FEE_SUCCESS;
  if (has(n, /sucumb/)) return CODE.FEE_SUCUMBENCIA;
  if (has(n, /honorario|consulta|contrato|mensalidade|iniciais|parecer|assessoria/)) return CODE.FEE_CONTRACT;
  if (entryType === "FEE") return CODE.FEE_CONTRACT;
  return CODE.OTHER_REVENUE;
}

/** Valores em centavos de uma string decimal do banco ("1234.50"), sem ponto flutuante. */
export function centsOf(v: { toString(): string } | string | null | undefined): bigint {
  const s = (v ?? "0").toString().trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,2})\d*)?$/.exec(s);
  if (!m) return 0n;
  const c = BigInt(m[2]!) * 100n + BigInt((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] ? -c : c;
}
