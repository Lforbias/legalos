/**
 * Traduz o motivo de uma falha de envio do WhatsApp (códigos da Cloud API da Meta e erros do QR-Code) em orientação clara
 * para o escritório. Códigos conferidos na documentação pública de erros da Cloud API; os não listados caem na mensagem genérica.
 */
export type WaFailureKind = "NO_ACCOUNT" | "NO_WHATSAPP" | "OUT_OF_WINDOW" | "NOT_ALLOWED" | "RATE_LIMIT" | "TEMPLATE" | "AUTH" | "BLOCKED" | "NETWORK" | "OTHER";

export type WaFailure = { kind: WaFailureKind; message: string; /** o e-mail pode assumir a entrega */ fallbackToMail: boolean };

const BY_CODE: Record<number, WaFailure> = {
  131026: { kind: "NO_WHATSAPP", message: "Esse número não recebe mensagens pelo WhatsApp (sem WhatsApp, número errado ou aplicativo desatualizado). Confira o celular ou use o e-mail.", fallbackToMail: true },
  133010: { kind: "AUTH", message: "O número do escritório ainda não está registrado na Meta. Conclua o registro do número no painel da Meta.", fallbackToMail: true },
  131047: { kind: "OUT_OF_WINDOW", message: "Passou de 24 horas desde a última mensagem dessa pessoa: a Meta só deixa o escritório começar a conversa com um modelo de mensagem aprovado. Crie e aprove os modelos de assinatura (passo a passo na tela).", fallbackToMail: true },
  131030: { kind: "NOT_ALLOWED", message: "Esse número não está na lista de destinatários permitidos do número de teste da Meta. Adicione-o na lista ou use o número definitivo do escritório.", fallbackToMail: true },
  131048: { kind: "RATE_LIMIT", message: "A Meta limitou os envios do escritório por suspeita de spam. Aguarde e envie menos mensagens iguais em sequência.", fallbackToMail: true },
  131056: { kind: "RATE_LIMIT", message: "Muitas mensagens para a mesma pessoa em pouco tempo. Aguarde alguns minutos.", fallbackToMail: true },
  130429: { kind: "RATE_LIMIT", message: "O limite de envios por segundo da conta foi atingido. Tente de novo em instantes.", fallbackToMail: true },
  131049: { kind: "RATE_LIMIT", message: "A Meta decidiu não entregar essa mensagem para proteger a pessoa (limite de mensagens de empresas). Tente mais tarde ou use o e-mail.", fallbackToMail: true },
  131042: { kind: "BLOCKED", message: "Há um problema de pagamento na conta do WhatsApp Business na Meta. Regularize no painel da Meta.", fallbackToMail: true },
  131031: { kind: "BLOCKED", message: "A conta do WhatsApp Business foi bloqueada pela Meta. Veja o aviso no painel da Meta.", fallbackToMail: true },
  131051: { kind: "OTHER", message: "O WhatsApp não aceitou esse tipo de mensagem.", fallbackToMail: true },
  132000: { kind: "TEMPLATE", message: "O modelo de mensagem tem outro número de variáveis do que o LegalOS envia. Recrie os modelos de assinatura pela tela de passo a passo.", fallbackToMail: true },
  132001: { kind: "TEMPLATE", message: "O modelo de mensagem não existe (ou não está nesse idioma) na conta da Meta. Recrie os modelos de assinatura e sincronize.", fallbackToMail: true },
  132005: { kind: "TEMPLATE", message: "O texto do modelo ficou grande demais depois de preenchido.", fallbackToMail: true },
  132012: { kind: "TEMPLATE", message: "O formato das variáveis do modelo não confere com o aprovado pela Meta. Recrie os modelos de assinatura.", fallbackToMail: true },
  132015: { kind: "TEMPLATE", message: "O modelo de mensagem está pausado pela Meta por baixa qualidade. Crie um novo modelo de assinatura.", fallbackToMail: true },
  132016: { kind: "TEMPLATE", message: "O modelo de mensagem foi desativado pela Meta. Crie um novo modelo de assinatura.", fallbackToMail: true },
  190: { kind: "AUTH", message: "A Meta recusou o token de acesso do escritório (inválido ou expirado). Gere um token novo e reconecte o WhatsApp.", fallbackToMail: true },
};

/** `code`: código de erro da Meta (WhatsappApiError.code); `status`: HTTP; `message`: texto original. */
export function explainWhatsappFailure(e: { code?: number | null; status?: number | null; message?: string } | null | undefined): WaFailure {
  if (e?.code != null && BY_CODE[e.code]) return BY_CODE[e.code]!;
  const msg = e?.message ?? "";
  if (/ainda não foi conectado/i.test(msg)) return { kind: "NO_ACCOUNT", message: "O WhatsApp ainda não foi conectado neste escritório. Conecte em Atendimento → Configurações.", fallbackToMail: true };
  if (/desligado/i.test(msg)) return { kind: "NO_ACCOUNT", message: "O WhatsApp do escritório está desligado. Ligue em Atendimento → Configurações.", fallbackToMail: true };
  if (/QR|desconect|sess[ãa]o/i.test(msg) && !/Meta/i.test(msg)) return { kind: "NO_ACCOUNT", message: "O WhatsApp do escritório (QR-Code) está desconectado. Leia o QR-Code de novo em Atendimento → Configurações.", fallbackToMail: true };
  if (/rede ou tempo esgotado/i.test(msg)) return { kind: "NETWORK", message: "Não foi possível falar com a Meta agora (rede ou tempo esgotado). Tente de novo em instantes.", fallbackToMail: true };
  if (e?.status === 401) return BY_CODE[190]!;
  if (e?.status === 429) return { kind: "RATE_LIMIT", message: "A Meta pediu para reduzir o ritmo de envios. Tente de novo em instantes.", fallbackToMail: true };
  return { kind: "OTHER", message: msg ? `O WhatsApp não enviou a mensagem: ${msg}` : "O WhatsApp não enviou a mensagem.", fallbackToMail: true };
}
