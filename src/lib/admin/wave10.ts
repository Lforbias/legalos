/** Sugestão simples por palavras: quem decide é sempre quem lê o reporte. */
export function suggestTriage(text: string): { area: string; urgent: boolean } {
  const t = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const areas: [string, RegExp][] = [
    ["Financeiro", /boleto|pix|pagamento|cobranca|fatura|financeir/],
    ["Prazos e agenda", /prazo|agenda|audiencia|compromisso/],
    ["Intimações e tribunais", /intimacao|publicacao|tribunal|pje|eproc|djen|certificado/],
    ["WhatsApp", /whatsapp|conversa|mensagem|atendimento/],
    ["Acesso", /senha|login|entrar|acesso|codigo de verificacao|2fa/],
    ["Documentos", /documento|arquivo|pdf|anexo|assinatura|drive/],
  ];
  return {
    area: areas.find(([, r]) => r.test(t))?.[0] ?? "Geral",
    urgent: /nao consigo|parou|perdi|perdemos|urgente|sumiu|apagou|fora do ar|prazo/.test(t),
  };
}

const PUBLIC_DOMAINS = new Set(["gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "yahoo.com.br", "icloud.com", "live.com", "uol.com.br", "bol.com.br", "terra.com.br"]);

/** Mesma caixa escrita de outro jeito (ponto ou +algo) ou várias contas do mesmo domínio próprio na mesma campanha. */
export function suspiciousRedemptions(rows: { campaign: string; email: string }[]): { campaign: string; reason: string; emails: string[] }[] {
  const groups = new Map<string, { campaign: string; reason: string; emails: Set<string> }>();
  const add = (key: string, campaign: string, reason: string, email: string) => {
    const g = groups.get(key) ?? { campaign, reason, emails: new Set<string>() };
    g.emails.add(email);
    groups.set(key, g);
  };
  for (const r of rows) {
    const [local = "", domain = ""] = r.email.toLowerCase().split("@");
    let box = local.split("+")[0]!;
    if (domain === "gmail.com") box = box.replaceAll(".", "");
    add(`b|${r.campaign}|${box}@${domain}`, r.campaign, "mesma caixa de e-mail escrita de formas diferentes", r.email);
    if (!PUBLIC_DOMAINS.has(domain)) add(`d|${r.campaign}|${domain}`, r.campaign, `várias contas do domínio ${domain}`, r.email);
  }
  return [...groups.entries()].filter(([k, g]) => g.emails.size >= (k.startsWith("b|") ? 2 : 3)).map(([, g]) => ({ campaign: g.campaign, reason: g.reason, emails: [...g.emails] }));
}

export const CHECKLIST_IDS = ["client", "case", "team", "documents", "messaging"] as const;
export type ChecklistText = Partial<Record<(typeof CHECKLIST_IDS)[number], { title?: string; detail?: string; href?: string }>>;
