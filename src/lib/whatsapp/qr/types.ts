/**
 * Conexão do WhatsApp por QR-Code (WhatsApp Web). NÃO é a API oficial: viola os termos do WhatsApp, o número pode ser banido
 * e a sessão pode cair a qualquer momento. Fica isolada atrás desta interface para poder ser trocada ou removida sem tocar no resto.
 */
export type MediaKind = "image" | "document" | "audio" | "video" | "sticker";

export type QrInbound = {
  /** Identificador da mensagem no WhatsApp (sem prefixo). */
  id: string;
  /** Conversa: número só com dígitos (com 55) ou `lid:<dígitos>` quando o WhatsApp só informa o identificador oculto. */
  chat: string;
  fromMe: boolean;
  name: string | null;
  text: string | null;
  timestamp: Date;
  /** Tipo que o LegalOS não sabe mostrar: entra como marcador "[tipo não suportado]". */
  unsupported?: boolean;
  /** Mensagem citada (resposta), sem prefixo. */
  quotedId?: string;
  /** Não é mensagem nova: reação, edição ou exclusão da mensagem `target` (sem prefixo). */
  action?: { kind: "reaction" | "edit" | "delete"; target: string; value: string | null };
  media: { kind: MediaKind; mime: string | null; filename: string | null; download: () => Promise<Buffer>; /** Dados para baixar o arquivo depois, inclusive após reiniciar. */ ref?: string } | null;
};

export type QrEvent =
  | { type:"call"; call:{id:string;chat:string;status:"offer"|"ringing"|"accept"|"reject"|"timeout"|"terminate";video:boolean;at:Date} }
  | { type: "qr"; qr: string }
  | { type: "open"; phone: string | null }
  | { type: "close"; loggedOut: boolean; reason: string }
  | { type: "message"; msg: QrInbound }
  /** Histórico vindo do aparelho (na leitura do QR-Code, em mensagens sincronizadas depois ou a pedido). `contacts` traz os nomes da agenda. */
  | { type: "history"; messages: QrInbound[]; contacts?: { chat: string; name: string }[]; /** Resposta a um pedido de mensagens antigas. */ onDemand?: { requestId: string | null } }
  /** O próprio escritório leu no celular: até a mensagem `id`, ou a conversa inteira quando não vem id. */
  | { type: "read"; chat: string; id?: string }
  | { type: "status"; id: string; status: "sent" | "delivered" | "read" | "failed" };

export type OutMedia = { kind: "image" | "document" | "audio" | "video"; buffer: Buffer; mime: string; filename: string; caption: string | null; /** Mensagem de voz (Ogg/Opus gravado na plataforma). */ voice?: boolean };

export interface QrSession {
  profilePictureUrl?(chat: string): Promise<string | undefined>;
  sendText(chat: string, body: string): Promise<string>;
  sendMedia(chat: string, m: OutMedia): Promise<string>;
  /** Pede ao celular mensagens anteriores à mais antiga conhecida; chegam depois como evento `history`. Exige o celular online. */
  fetchOlder?(chat: string, oldest: { id: string; fromMe: boolean; timestamp: Date }, count: number): Promise<string | void>;
  /** Baixa um arquivo a partir do `ref` recebido com a mensagem. */
  downloadMedia?(ref: string): Promise<Buffer>;
  /** Liga para o contato. `null`: não atenderam. Só existe com LEGALOS_WHATSAPP_CALLS=1. */
  call?(chat: string): Promise<CallHandle | null>;
  logout(): Promise<void>;
  close(): void;
}

/** Ligação atendida. O áudio é PCM 16 bits, mono, 16 kHz. */
export type CallHandle = {
  say(pcm: Buffer): Promise<void>;
  listen(): Promise<Buffer>;
  hangup(): Promise<void>;
  ended(): boolean;
};

/** Armazenamento chave-valor do estado de autenticação (o conteúdo é cifrado antes de ir ao banco). */
export interface AuthKv {
  get(key: string): Promise<string | null>;
  set(entries: [string, string | null][]): Promise<void>;
  clear(): Promise<void>;
}

export interface QrDriver {
  connect(opts: { accountId: string; kv: AuthKv; onEvent: (e: QrEvent) => void }): Promise<QrSession>;
}

/** Número/identificador de conversa → JID do WhatsApp. */
export function jidOfChat(chat: string): string {
  return chat.startsWith("lid:") ? `${chat.slice(4)}@lid` : `${chat}@s.whatsapp.net`;
}
