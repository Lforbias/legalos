"use client";

import { SERVICE_STATUSES, SERVICE_STATUS_LABEL, type ServiceStatus } from "@/lib/whatsapp/lifecycle";
import { serviceStatusAction } from "./operations-actions";
import { ManualCallForm } from "./operations-ui";
import { VoiceRecorder } from "./voice-recorder";
import { AudioPlayer } from "./audio-player";
import { MediaViewerProvider, useOpenMedia, type ViewerItem } from "./media-viewer";
import { ArrowLeft, Check, CheckCheck, Bot, ChevronDown, Clock, Download, FileText, FolderCheck, FolderInput, History, PanelRight, Paperclip, Phone, Play, SendHorizontal, TriangleAlert, X, Zap } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow, useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { Menu } from "@/components/ui/menu";
import { Avatar } from "./avatar";
import { EmojiPicker } from "./emoji-picker";
import { SidePanel, type PanelView } from "./side-panel";
import { ConversationExtras, type ConversationExtrasData } from "./extras-ui";
import { ConversationTools, TranscribeButton, type ConvToolsData } from "./tools-ui";
import { MetaPanel, type FieldOpt, type LabelOpt } from "./meta-panel";
import { WaText, isJumboEmoji } from "./wa-format";
import { ChatActions, MessageActions, type Can, type Links, type Panel } from "./links-panel";
import { BlockContact } from "./block-contact";
import { ResendButton } from "./resend-button";
import { canResend, currentText, draftKey, loadDraft, saveDraft } from "./message-view";
import { ClientDocumentsMenu, ConfirmDocumentSend, type ClientDocumentRef } from "./client-documents-picker";
import { syncTemplatesAction, addNoteAction, assignAction, attachToDocumentsAction, setConversationBotAction, linkClientAction, readOlderMessagesAction, olderRequestStatusAction, requestOlderFromPhoneAction, retryMediaAction, searchClientsAction, sendMessageAction, sendTemplateAction, setStatusAction, transferQueueAction } from "./actions";
import { WHATSAPP_FILE_MAX_BYTES, WHATSAPP_FILE_TOO_BIG } from "@/modules/whatsapp/limits";
import { plural } from "@/lib/format/plural";

export type MessageView = { id: string; direction: "IN" | "OUT" | "NOTE"; type: string; body: string | null; mediaMime: string | null; mediaName: string | null; hasMedia: boolean; mediaPending?: boolean; status: string; error: string | null; automatic: boolean; historical?: boolean; archived?: boolean; createdAt: string; authorName: string | null;
  editedBody?: string | null; editedAt?: string | null; deletedAt?: string | null;
  reactions?: { contact: string | null; team: string | null } | null;
  replyTo?: { id: string | null; direction: "IN" | "OUT" | null; text: string | null; deleted: boolean } | null };
export type TemplateView = { id: string; name: string; language: string; body: string; variableCount: number };
export type ChatView = {
  backHref?: string;
  profilePhoto?: boolean;
  id: string; title: string; phone: string; status: string; serviceStatus?:string; client: { id: string; name: string } | null; assignedToId: string | null;
  case: Links["case"]; cases: Links["cases"]; actionCaseId?: string; lead: Links["lead"]; can: Can;
  windowOpen: boolean; windowClosesAt: string | null; canWrite: boolean; canLinkClient: boolean; me: string;
  queueId: string | null;
  /** Quem administra o WhatsApp pode buscar os modelos da Meta daqui mesmo. */
  canSyncTemplates?: boolean;
  /** O número desta conversa está desligado: não há como enviar (nota interna continua). */
  numberOff?: boolean;
  /** Contato bloqueado na LegalOS: nada é enviado a ele (nota interna continua). */
  blocked?: boolean;
  /** Chatbot nesta conversa (on) e se o escritório tem alguma resposta automática ligada (office). */
  bot?: { on: boolean; office: boolean };
  /** Prazo para ajuizar mais apertado do contato. */
  limitation?: { text: string; href: string };
};

const STATUS_LABEL: Record<string, string> = { PENDING: "Enviando…", SENT: "Enviada", DELIVERED: "Entregue", READ: "Lida", FAILED: "Falhou" };
/** Fuso do escritório: servidor e navegador formatam igual as horas e os separadores de dia. */
const TimeZoneContext = React.createContext<string | undefined>(undefined);
const hm = (iso: string, timeZone?: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone });
const fmt = (iso: string, timeZone?: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone });
const dayKey = (iso: string, timeZone?: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone });
/** Data do calendário (dd/mm/aaaa) como número de dias, para contar a diferença sem depender do fuso de quem renderiza. */
const dayNumber = (key: string) => { const [d, m, y] = key.split("/").map(Number); return Date.UTC(y!, m! - 1, d) / 86400_000; };
function dayLabel(iso: string, timeZone?: string): string {
  const key = dayKey(iso, timeZone);
  const days = dayNumber(dayKey(new Date().toISOString(), timeZone)) - dayNumber(key);
  if (days === 0) return "Hoje";
  if (days === 1) return "Ontem";
  if (days < 7) { const w = new Date(iso).toLocaleDateString("pt-BR", { weekday: "long", timeZone }); return w.charAt(0).toUpperCase() + w.slice(1); }
  return key;
}
/** Mensagens da mesma pessoa em sequência (até 10 min) formam um bloco: só a primeira leva o rabicho. */
const sameRun = (a: MessageView | undefined, b: MessageView) =>
  !!a && a.direction === b.direction && b.direction !== "NOTE" && (a.authorName ?? "") === (b.authorName ?? "") && a.automatic === b.automatic && new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < 600_000;

function Ticks({ status }: { status: string }) {
  if (status === "FAILED") return <TriangleAlert className="h-3.5 w-3.5 text-danger" aria-hidden />;
  if (status === "PENDING") return <Clock className="h-3 w-3" aria-hidden />;
  if (status === "SENT") return <Check className="h-3.5 w-3.5" aria-hidden />;
  return <CheckCheck className="h-3.5 w-3.5" style={status === "READ" ? { color: "var(--wa-tick)" } : undefined} aria-hidden />;
}

function Meta({ m, overlay }: { m: MessageView; overlay?: boolean }) {
  const tz = React.useContext(TimeZoneContext);
  const mine = m.direction === "OUT";
  return (
    <span className={`pointer-events-none absolute bottom-1 right-2 flex items-center gap-1 whitespace-nowrap text-[11px] leading-none ${overlay ? "rounded-full bg-black/40 px-1.5 py-1 text-white" : "text-[var(--wa-meta)]"}`} title={m.historical ? "Mensagem importada do histórico" : undefined}>
      <time dateTime={m.createdAt}>{hm(m.createdAt, tz)}</time>
      {mine ? <span className="inline-flex items-center" title={STATUS_LABEL[m.status] ?? m.status}><Ticks status={m.status} /><span className="sr-only">{STATUS_LABEL[m.status] ?? m.status}</span></span> : null}
    </span>
  );
}

/** "Chatbot: Sim/Não" da conversa (como no ChatGuru). */
function BotSwitch({ conversationId, initial, office, manage, onMsg }: { conversationId: string; initial: boolean; office: boolean; manage?: boolean; onMsg: (m: { tone: "error" | "success"; text: string }) => void }) {
  const [on, setOn] = React.useState(initial);
  // Outra pessoa (ou automação) pode mudar o chatbot: quando o servidor manda um valor novo, ele vale.
  const [seen, setSeen] = React.useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setOn(initial);
  }
  const [pending, start] = React.useTransition();
  const router = useRouter();
  const toggle = () => {
    const next = !on;
    setOn(next);
    start(async () => {
      const r = await setConversationBotAction(conversationId, next);
      if (!r.ok) {
        setOn(!next);
        onMsg({ tone: "error", text: r.message ?? "Não foi possível mudar o robô." });
      } else router.refresh();
    });
  };
  // Sem nenhuma resposta automática ligada no escritório não há robô: nada de "Sim" aceso.
  if (!office) {
    return (
      <div className="flex items-center justify-between gap-3 py-1" data-testid="wa-bot-switch">
        <span className="flex items-center gap-2 text-sm text-muted"><Bot className="h-4 w-4" aria-hidden />Robô: desligado</span>
        {manage ? <Link href="/atendimento/configuracoes?aba=automaticas#chat-automacoes" className="text-sm font-medium text-primary-text underline">Ligar</Link> : null}
      </div>
    );
  }
  return (
    <div className="py-1" data-testid="wa-bot-switch">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-sm"><Bot className="h-4 w-4 text-muted" aria-hidden />Robô:</span>
        <button type="button" role="switch" aria-checked={on} aria-label="Robô nesta conversa" disabled={pending} onClick={toggle}
          className={`relative inline-flex h-7 w-[62px] shrink-0 items-center rounded-md border text-xs font-semibold transition-colors disabled:opacity-60 ${on ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface-3 text-muted"}`}>
          <span aria-hidden className={`absolute top-0.5 h-[22px] w-2 rounded-sm bg-white shadow transition-all ${on ? "right-0.5" : "left-0.5"}`} />
          <span className={`w-full ${on ? "pr-3" : "pl-3"}`}>{on ? "Sim" : "Não"}</span>
        </button>
      </div>
      <p className="mt-1 text-[11.5px] leading-4 text-muted">
        {!on ? "Nada automático responde este cliente (menu, ausência, palavra-chave, reenvio e intenções)." : "As respostas automáticas do escritório valem nesta conversa."}
      </p>
    </div>
  );
}

export type ArchiveOpts = { client: { id: string; name: string } | null; onDone: (m: { tone: "error" | "success"; text: string }) => void };

/** Botão no balão: guarda a foto, o áudio, o vídeo ou o arquivo nos documentos do cliente vinculado. */
function ArchiveButton({ m, opts }: { m: MessageView; opts: ArchiveOpts }) {
  // Arquivar pelo menu da mensagem também muda o rótulo do balão: a informação do servidor vale.
  const [archivedHere, setDone] = React.useState(false);
  const done = !!m.archived || archivedHere;
  const [pending, start] = React.useTransition();
  const router = useRouter();
  const cls = "inline-flex items-center gap-1 text-[12px] font-medium";
  if (done && opts.client) {
    return (
      <Link href={`/clientes/${opts.client.id}?aba=documentos`} className={`${cls} text-[var(--wa-meta)] hover:underline`} data-testid="wa-archived" title={`Nos documentos de ${opts.client.name}`}>
        <FolderCheck className="h-3.5 w-3.5" aria-hidden />Arquivado no cliente
      </Link>
    );
  }
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="wa-archive"
      className={`${cls} text-[var(--wa-link)] hover:underline disabled:opacity-60`}
      title={opts.client ? `Guardar nos documentos de ${opts.client.name}` : "Vincule a conversa a um cliente para arquivar"}
      onClick={() => {
        if (!opts.client) {
          opts.onDone({ tone: "error", text: "Para arquivar, vincule esta conversa a um cliente (campo “Vincular a um cliente” no topo da conversa)." });
          return;
        }
        const client = opts.client;
        start(async () => {
          const r = await attachToDocumentsAction(m.id, "client");
          if (r.ok) {
            setDone(true);
            opts.onDone({ tone: "success", text: r.data?.already ? `Este arquivo já estava nos documentos de ${client.name}.` : `Arquivado nos documentos de ${client.name}.` });
            router.refresh();
          } else opts.onDone({ tone: "error", text: r.message ?? "Não foi possível arquivar." });
        });
      }}
    >
      {pending ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden /> : <FolderInput className="h-3.5 w-3.5" aria-hidden />}
      {pending ? "Arquivando…" : "Arquivar no cliente"}
    </button>
  );
}

/** Arquivo que ainda não veio do celular: dá para tentar de novo. */
function PendingMedia({ m }: { m: MessageView }) {
  const router = useRouter();
  const [state, setState] = React.useState<"idle" | "loading" | "done">("idle");
  const [error, setError] = React.useState<string | null>(null);
  const retry = () => {
    setState("loading");
    setError(null);
    void retryMediaAction(m.id).then((r) => {
      if (r.ok) { setState("done"); router.refresh(); return; }
      setState("idle");
      setError(r.message ?? "Não foi possível baixar o arquivo.");
    }).catch(() => { setState("idle"); setError("Não foi possível baixar o arquivo."); });
  };
  return (
    <div className="mb-1 flex min-w-[220px] flex-col gap-1 rounded-md bg-black/5 p-2.5 dark:bg-white/5" data-testid="wa-media-pending">
      <span className="truncate text-sm font-medium">{m.mediaName ?? "Arquivo"}</span>
      {state === "done" ? <a href={`/api/whatsapp/media/${m.id}`} target="_blank" rel="noopener" className="text-xs font-medium text-primary-text underline">Arquivo baixado. Abrir</a> : (
        <>
          <span className="text-xs opacity-70">Ainda não foi baixado do WhatsApp.</span>
          <Button size="sm" variant="secondary" className="w-fit" loading={state === "loading"} onClick={retry}>Baixar agora</Button>
        </>
      )}
      {error ? <span role="alert" className="text-[11px] text-danger">{error}</span> : null}
    </div>
  );
}

function Bubble({ m, first, actions, transcript, canTranscribe, contact, archive, resend }: { resend?: React.ReactNode; m: MessageView; first: boolean; actions?: React.ReactNode; transcript?: string | null; canTranscribe?: boolean; contact: { name: string; photoId?: string }; archive?: ArchiveOpts }) {
  const mine = m.direction === "OUT";
  const openMedia = useOpenMedia();
  const tz = React.useContext(TimeZoneContext);
  if (m.direction === "NOTE") {
    return (
      <div className="group relative mx-auto my-2 w-fit max-w-[85%] rounded-lg border border-warning/40 bg-warning-bg px-3 py-1.5 text-sm text-warning shadow-sm" data-testid="wa-msg-note">
        {actions ? <div className="absolute right-1 top-1 z-10 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">{actions}</div> : null}
        <div className="mb-0.5 text-[11px] font-semibold">Nota interna · {m.authorName ?? "—"} · {hm(m.createdAt, tz)}</div>
        {m.body ? <p className="whitespace-pre-wrap break-words"><WaText text={m.body} /></p> : null}
      </div>
    );
  }
  const src = `/api/whatsapp/media/${m.id}`;
  const isImage = m.hasMedia && (m.type === "image" || !!m.mediaMime?.startsWith("image/")) && m.type !== "sticker";
  const isSticker = m.hasMedia && m.type === "sticker";
  const isVideo = m.hasMedia && (m.type === "video" || !!m.mediaMime?.startsWith("video/"));
  const isAudio = m.hasMedia && m.type === "audio";
  const isDoc = m.hasMedia && !isImage && !isSticker && !isVideo && !isAudio;
  const body = currentText(m);
  const jumbo = !m.hasMedia && isJumboEmoji(body);
  const showArchive = !!archive && m.direction === "IN" && m.hasMedia && !isSticker;
  const visualOnly = (isImage || isVideo || isSticker) && !body && !showArchive;
  const bare = isSticker || jumbo;
  const box = bare
    ? ""
    : `${mine ? "bg-[var(--wa-out)] text-[var(--wa-out-fg)]" : "bg-[var(--wa-in)] text-[var(--wa-in-fg)]"} shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${first ? (mine ? "rounded-tr-none wa-tail-out" : "rounded-tl-none wa-tail-in") : ""}`;
  const metaW = mine ? "w-[70px]" : "w-[50px]";
  // O lado e a cor do balão não são lidos: o leitor de tela recebe quem falou.
  const speaker = !mine ? `${contact.name} disse:` : m.automatic ? "Mensagem automática do escritório:" : `${m.authorName ?? "O escritório"} respondeu:`;
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"} ${first ? "mt-2.5" : "mt-0.5"}`}>
      <div className={`group relative w-fit max-w-[min(85%,560px)] rounded-lg text-[14.2px] leading-[19px] ${box} ${visualOnly || bare ? "p-1" : "px-2 pb-2 pt-1.5"}`} data-testid={`wa-msg-${m.direction.toLowerCase()}`}>
        {actions ? <div className="absolute right-1 top-1 z-10 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">{actions}</div> : null}
        <span className="sr-only select-none">{speaker} </span>
        {mine && first && m.automatic ? <div aria-hidden className={`mb-0.5 text-[12px] font-medium italic opacity-75 ${visualOnly ? "px-1" : ""}`}>Mensagem automática</div> : null}
        {mine && first && m.authorName && !m.automatic ? <div aria-hidden className={`mb-0.5 text-[12.5px] font-semibold text-primary-text ${visualOnly ? "px-1" : ""}`}>{m.authorName}</div> : null}
        {m.deletedAt ? <p className="mb-1 text-[12px] font-medium italic text-warning" data-testid="wa-deleted">Apagada no WhatsApp (conteúdo mantido aqui) · <time dateTime={m.deletedAt}>{fmt(m.deletedAt, tz)}</time></p> : null}
        {m.replyTo ? (
          <div className="mb-1 rounded-md border-l-4 border-primary/60 bg-black/5 px-2 py-1 text-[12.5px] leading-4 dark:bg-white/5" data-testid="wa-quote">
            <span className="block font-semibold text-primary-text">{m.replyTo.direction === "IN" ? contact.name : m.replyTo.direction === "OUT" ? "Equipe" : "Mensagem citada"}{m.replyTo.deleted ? " · apagada" : ""}</span>
            <span className="line-clamp-2 break-words opacity-80">{m.replyTo.id === null ? "Mensagem anterior que não está guardada aqui." : m.replyTo.text}</span>
          </div>
        ) : null}
        {isImage ? (
          <button type="button" className="block cursor-zoom-in" aria-label="Abrir imagem" onClick={() => (openMedia ? openMedia(m.id) : window.open(src, "_blank", "noopener"))} data-testid="wa-open-image">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={m.mediaName ?? "Imagem"} loading="lazy" className={`max-h-[330px] min-w-[120px] max-w-full rounded-md object-cover ${body ? "mb-1" : ""}`} />
          </button>
        ) : isSticker ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="Figurinha" loading="lazy" className="h-36 w-36 object-contain" />
        ) : isVideo ? (
          openMedia ? (
            <button type="button" className={`relative block overflow-hidden rounded-md bg-black ${body ? "mb-1" : ""}`} aria-label="Abrir vídeo" onClick={() => openMedia(m.id)} data-testid="wa-open-video">
              <video preload="metadata" muted playsInline src={`${src}#t=0.1`} className="max-h-[330px] min-h-[120px] min-w-[200px] max-w-full" aria-hidden tabIndex={-1} />
              <span className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white"><Play className="ml-0.5 h-6 w-6 fill-current" aria-hidden /></span>
            </button>
          ) : (
            <video controls preload="metadata" src={src} className={`max-h-[330px] max-w-full rounded-md bg-black ${body ? "mb-1" : ""}`} aria-label="Vídeo" />
          )
        ) : isAudio ? (
          <AudioPlayer
            id={m.id}
            src={src}
            mine={mine}
            avatar={<Avatar name={mine ? m.authorName ?? "Equipe" : contact.name} size={46} conversationId={mine ? undefined : contact.photoId} />}
            footer={<>
              <TranscribeButton messageId={m.id} initial={transcript ?? null} enabled={!!canTranscribe} />
              {showArchive ? <div className="mt-0.5 pl-1"><ArchiveButton m={m} opts={archive!} /></div> : null}
            </>}
          />
        ) : isDoc ? (
          <a href={src} download className="mb-1 flex min-w-[220px] items-center gap-3 rounded-md bg-black/5 p-2.5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10">
            <FileText className="h-8 w-8 shrink-0 opacity-70" aria-hidden />
            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{m.mediaName ?? "Documento"}</span><span className="block truncate text-[11px] uppercase opacity-60">{m.mediaMime?.split("/").at(-1) ?? "arquivo"}</span></span>
            <Download className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
          </a>
        ) : null}
        {m.mediaPending ? <PendingMedia m={m} /> : null}
        {showArchive && !isAudio ? <div className={`mb-1 ${isImage || isVideo ? "px-1" : ""}`}><ArchiveButton m={m} opts={archive!} /></div> : null}
        {m.type === "call" ? <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold"><Phone className="h-3.5 w-3.5" aria-hidden />Ligação · {m.automatic ? "evento do aparelho" : "registro manual"}</p> : null}
        {body ? (
          <p className={`whitespace-pre-wrap break-words ${jumbo ? "px-1 text-[40px] leading-[48px]" : ""} ${isImage || isVideo ? "px-1" : ""}`}>
            <WaText text={body} />
            <span aria-hidden className={`inline-block h-3 ${metaW}`} />
          </p>
        ) : !visualOnly && !bare ? <span aria-hidden className={`inline-block h-3 ${metaW}`} /> : null}
        {m.direction === "IN" && m.error ? <p className="mt-1 text-[11px] text-warning">{m.error}</p> : null}
        {mine && m.status === "FAILED" && m.error ? <p role="alert" className="mt-1 text-[11px] font-medium text-danger">{m.error}</p> : null}
        {resend ? <div className="mb-3.5">{resend}</div> : null}
        {m.editedAt ? <span className="block pr-20 text-[11px] italic opacity-60" data-testid="wa-edited" title={`Editada em ${fmt(m.editedAt, tz)}`}>editada</span> : null}
        <Meta m={m} overlay={visualOnly || bare} />
        {m.reactions ? (
          <div className="mb-4 mt-1 flex flex-wrap gap-1" data-testid="wa-reactions">
            {m.reactions.contact ? <span className="rounded-full border border-border bg-surface px-1.5 py-0.5 text-[13px] leading-4 text-fg" title={`Reação de ${contact.name}`}>{m.reactions.contact}<span className="sr-only"> reação de {contact.name}</span></span> : null}
            {m.reactions.team ? <span className="rounded-full border border-border bg-surface px-1.5 py-0.5 text-[13px] leading-4 text-fg" title="Reação da equipe">{m.reactions.team}<span className="sr-only"> reação da equipe</span></span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ChatPane({ chat, messages, team, queues = [], meta, quick, templates, side, extras, tools, transcripts, canTranscribe, historyCursor, embedded = false, timeZone, offerDocument }: { /** Documento escolhido fora da conversa: só abre a confirmação, nada é enviado sozinho. */ offerDocument?: ClientDocumentRef; timeZone?: string; historyCursor?: string | null; chat: ChatView; messages: MessageView[]; team: { id: string; name: string }[]; queues?: { id: string; name: string }[]; meta?: { labels: LabelOpt[]; selected: string[]; fields: FieldOpt[]; values: Record<string, string> }; quick: { id: string; shortcut: string; title: string; body: string }[]; templates: TemplateView[]; side?: PanelView; extras?: ConversationExtrasData; tools?: ConvToolsData; transcripts?: Record<string, string>; canTranscribe?: boolean; embedded?: boolean }) {
  const router = useRouter();
  const [docToSend, setDocToSend] = React.useState<ClientDocumentRef | null>(offerDocument ?? null);
  const [sendingDoc, setSendingDoc] = React.useState(false);
  const [history, setHistory] = React.useState<{ messages: MessageView[]; cursor: string | null }>();
  const [loadingHistory, loadHistory] = React.useTransition();
  const cursor = history ? history.cursor : historyCursor;
  const draft = draftKey(chat.me, chat.id);
  const [text, setText] = React.useState(() => loadDraft(draft, embedded).text);
  const [note, setNote] = React.useState(() => loadDraft(draft, embedded).note);
  React.useEffect(() => saveDraft(draft, { text, note }, embedded), [draft, text, note, embedded]);
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [msg, setMsg] = React.useState<{ tone: "error" | "success"; text: string } | null>(null);
  // arquivo segurado pela trava do CPF: só sai de novo com o motivo escrito (e na mesma conversa)
  const [held, setHeld] = React.useState<{ chatId: string; file: File; caption: string; message: string } | null>(null);
  const [heldReason, setHeldReason] = React.useState("");
  const [pending, start] = React.useTransition();
  const historyRef = React.useRef<HTMLDivElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [tpl, setTpl] = React.useState("");
  const [panel, setPanel] = React.useState<Panel>(null);
  const [panelN, setPanelN] = React.useState(0);
  const defaultActionCase = chat.cases.length === 1 ? chat.cases[0]!.id : chat.cases.length === 0 ? chat.case?.id ?? "" : "";
  const [targetCaseId, setTargetCaseId] = React.useState(chat.actionCaseId ?? defaultActionCase);
  const [detailsOpen, setDetailsOpen] = React.useState<boolean>();
  const detailsId = React.useId();
  const showDetails = React.useRef<HTMLButtonElement>(null);
  const closeDetails = React.useRef<HTMLButtonElement>(null);
  const toggleDesktopDetails = React.useRef<HTMLButtonElement>(null);
  const hideDetails = () => {
    setDetailsOpen(false);
    requestAnimationFrame(() => {
      const mobileButton = showDetails.current;
      (mobileButton?.offsetParent ? mobileButton : toggleDesktopDetails.current)?.focus();
    });
  };
  const openPanel = (p: Panel) => {
    setPanelN((n) => n + 1);
    setPanel(p);
    if (p && side) setDetailsOpen(true);
  };
  const links: Links = { client: chat.client, case: chat.case, cases: chat.cases, lead: chat.lead };
  // Processo-alvo padrão recalculado quando a conversa ou seus vínculos mudam (ajuste de estado no render, sem efeito em cascata).
  const targetKey = `${chat.id}|${chat.actionCaseId ?? ""}|${chat.cases.map((c) => c.id).join(",")}`;
  const [targetKeySeen, setTargetKeySeen] = React.useState("");
  if (targetKeySeen !== targetKey) {
    setTargetKeySeen(targetKey);
    setTargetCaseId(chat.actionCaseId ? chat.actionCaseId : chat.cases.length === 1 ? chat.cases[0]!.id : chat.cases.length === 0 ? chat.case?.id ?? "" : "");
  }
  const [params, setParams] = React.useState<string[]>([]);
  const [q, setQ] = React.useState("");
  const [found, setFound] = React.useState<{ id: string; name: string }[]>([]);
  const [linking, setLinking] = React.useState(false);

  // Conversa aberta pelo teclado (Enter na lista): o foco vai para a mensagem, ou para o chat se o envio estiver fechado.
  const taRef = React.useRef<HTMLTextAreaElement>(null);
  const chatBox = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const from = document.activeElement;
    if (embedded || !from?.matches(`a[href*="c=${chat.id}"]:focus-visible`)) return;
    (taRef.current ?? chatBox.current)?.focus();
  }, [chat.id, embedded]);
  const backToList = (e: React.KeyboardEvent) => {
    if (embedded || e.key !== "Escape" || e.defaultPrevented) return;
    if (e.target !== taRef.current && e.target !== chatBox.current) return;
    document.querySelector<HTMLAnchorElement>(`a[aria-current="page"][href*="c=${chat.id}"]`)?.focus();
  };

  const lastMessageId = messages.at(-1)?.id;
  // Nota automática no fim da conversa não puxa a tela de quem está lendo o histórico.
  const lastMine = messages.at(-1)?.direction === "OUT";
  const [atBottom, setAtBottom] = React.useState(true);
  const [unseen, setUnseen] = React.useState(0);
  const firstScroll = React.useRef(true);
  React.useEffect(() => {
    const el = historyRef.current;
    if (!el) return;
    // Só desce sozinho na abertura, quando já está no fim ou quando a mensagem é da equipe; lendo o histórico, a tela não pula.
    if (firstScroll.current || atBottom || lastMine) {
      el.scrollTop = el.scrollHeight;
      firstScroll.current = false;
      setUnseen(0);
    } else setUnseen((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessageId, chat.id]);
  const onScroll = () => {
    const el = historyRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAtBottom(bottom);
    if (bottom) setUnseen(0);
  };
  const toBottom = () => {
    const el = historyRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setUnseen(0);
  };

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, after?: () => void, onFail?: () => void, keepMsg?: boolean) =>
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) {
          onFail?.();
          setMsg({ tone: "error", text: r.message ?? "Não foi possível concluir." });
        } else {
          if (!keepMsg) setMsg(null);
          after?.();
        }
      } catch (e) {
        unstable_rethrow(e);
        onFail?.();
        setMsg({ tone: "error", text: "Falha de comunicação. Confira na conversa se saiu antes de tentar de novo." });
        return;
      }
      router.refresh();
    });

  const quickMatch = text.startsWith("/") ? quick.filter((r) => r.shortcut.startsWith(text.slice(1).toLowerCase())).slice(0, 5) : [];
  const selTpl = templates.find((t) => t.id === tpl);

  /** Devolve à caixa o que não saiu, sem apagar o que foi digitado enquanto isso. */
  const restoreText = (sent: string) => {
    const join = (now: string) => (now ? `${sent}\n${now}` : sent);
    // Falhou depois que a pessoa trocou de conversa: o texto volta pelo rascunho.
    if (!alive.current) saveDraft(draft, { text: join(loadDraft(draft, embedded).text), note }, embedded);
    else setText(join);
  };
  /** Quem enviou o erro: a sessão por QR-Code não passa pela Meta. */
  const carrier = chat.profilePhoto ? "O WhatsApp" : "A Meta";

  // O que está saindo aparece na conversa na hora; o que falhou fica ali, com "tentar de novo".
  const [outbox, setOutbox] = React.useState<{ id: number; chatId: string; body: string; failed: boolean; retry: () => void; discard: () => void }[]>([]);
  const outboxSeq = React.useRef(0);
  const outgoing = outbox.filter((o) => o.chatId === chat.id);
  const dropOut = (id: number) => setOutbox((list) => list.filter((o) => o.id !== id));
  const addOut = (body: string, retry: () => void, discard: () => void) => {
    const id = ++outboxSeq.current;
    setOutbox((list) => [...list, { id, chatId: chat.id, body, failed: false, retry: () => { dropOut(id); retry(); }, discard: () => { dropOut(id); discard(); } }]);
    setAtBottom(true);
    return id;
  };
  const failOut = (id: number) => setOutbox((list) => list.map((o) => (o.id === id ? { ...o, failed: true } : o)));
  React.useEffect(() => {
    const el = historyRef.current;
    if (el && outbox.length) el.scrollTop = el.scrollHeight;
  }, [outbox.length]);

  function sendText(body: string) {
    const id = addOut(body, () => sendText(body), () => restoreText(body));
    let saved = false; // o servidor registrou a mensagem (ela já aparece como "Falhou" na conversa)
    run(async () => {
      const r = await sendMessageAction(chat.id, body);
      if (r.ok && r.data?.status === "FAILED") { saved = true; return { ok: false, message: `${carrier} não aceitou a mensagem: ${r.data.error ?? "sem detalhe"}` }; }
      return r;
    }, () => React.startTransition(() => dropOut(id)), () => {
      if (saved || !alive.current) { dropOut(id); restoreText(body); } else failOut(id);
    });
  }

  function submit() {
    const body = text.trim();
    if (!body || pending) return;
    // A caixa é limpa já no clique: o que for digitado durante o envio é a próxima mensagem.
    setText("");
    if (note) {
      setAtBottom(true);
      run(() => addNoteAction(chat.id, body), undefined, () => restoreText(body));
    } else sendText(body);
  }

  /** Documento já guardado: baixa com a permissão de quem está logado e envia pelo mesmo caminho do clipe. */
  async function sendDocument(d: ClientDocumentRef) {
    setSendingDoc(true);
    try {
      const res = await fetch(`/api/documents/${d.id}`);
      if (!res.ok) throw new Error(String(res.status));
      const encoded = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
      const blob = await res.blob();
      setDocToSend(null);
      void upload(new File([blob], encoded ? decodeURIComponent(encoded) : d.name, { type: blob.type }));
    } catch {
      setMsg({ tone: "error", text: "Não foi possível abrir o documento. Nada foi enviado." });
    } finally {
      setSendingDoc(false);
    }
  }

  async function upload(file: File, recorded = false, voice = false, again?: string, override?: string) {
    if (file.size > WHATSAPP_FILE_MAX_BYTES) {
      setMsg({ tone: "error", text: WHATSAPP_FILE_TOO_BIG });
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    const fd = new FormData();
    fd.set("file", file);
    if (voice) fd.set("voice", "1");
    if (override) fd.set("override", override);
    setHeld(null);
    // Áudio não leva legenda no WhatsApp: o texto digitado fica na caixa.
    const audio = /\.(mp3|m4a|ogg|aac|amr)$/i.test(file.name);
    const caption = again ?? (recorded || audio ? "" : text.trim());
    const keptText = again === undefined && !recorded && audio && !!text.trim();
    if (caption) {
      fd.set("caption", caption);
      if (again === undefined) setText("");
    }
    const restore = () => { if (caption) restoreText(caption); };
    const label = voice || recorded ? "Áudio" : file.name;
    const id = addOut(caption ? `${label}\n${caption}` : label, () => void upload(file, recorded, voice, caption, override), restore);
    const failed = () => { if (alive.current) failOut(id); else { dropOut(id); restore(); } };
    start(async () => {
      try {
        const res = await fetch(`/api/whatsapp/conversations/${chat.id}/file`, { method: "POST", body: fd });
        const j = (await res.json().catch(() => ({}))) as { error?: string; status?: string; held?: boolean; warning?: string | null; fieldErrors?: Record<string, string[]> };
        if (j.held) {
          dropOut(id);
          restore();
          setMsg(null);
          setHeldReason("");
          setHeld({ chatId: chat.id, file, caption, message: j.error ?? "Envio segurado." });
        } else if (!res.ok) {
          failed();
          setMsg({ tone: "error", text: j.fieldErrors?.file?.[0] ?? j.error ?? "Não foi possível enviar o arquivo." });
        } else if (j.status === "FAILED") {
          dropOut(id);
          restore();
          setMsg({ tone: "error", text: `${carrier} não aceitou o arquivo: ${j.error ?? "sem detalhe"}` });
        } else {
          React.startTransition(() => dropOut(id));
          setMsg(keptText ? { tone: "success", text: "Áudio enviado sem legenda (o WhatsApp não aceita). O texto continua na caixa." } : j.warning ? { tone: "success", text: j.warning } : null);
        }
        router.refresh();
      } catch {
        failed();
        setMsg({ tone: "error", text: "Falha de comunicação ao enviar o arquivo. Confira na conversa se saiu antes de tentar de novo." });
      } finally {
        if (fileRef.current) fileRef.current.value = "";
      }
    });
  }

  // Ao carregar mensagens anteriores, mantém na tela a mesma mensagem que a pessoa estava lendo.
  const keepFromBottom = React.useRef<number | null>(null);
  React.useLayoutEffect(() => {
    const el = historyRef.current;
    if (el && keepFromBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottom.current;
      keepFromBottom.current = null;
    }
  }, [history]);

  function loadEarlier(from = cursor, quiet = false) {
    if (!from || loadingHistory) return;
    loadHistory(async () => {
      try {
        const result = await readOlderMessagesAction(chat.id, from);
        if (!result.ok || !result.data) {
          if (!quiet) setMsg({ tone: "error", text: result.message ?? "Não foi possível carregar o histórico." });
          return;
        }
        const page = result.data;
        const el = historyRef.current;
        if (el && page.messages.length) keepFromBottom.current = el.scrollHeight - el.scrollTop;
        setHistory((prev) => ({
          messages: Array.from(new Map([...page.messages, ...(prev?.messages ?? []), ...messages].map((message) => [message.id, message])).values()),
          cursor: page.historyCursor,
        }));
        if (!quiet) setMsg(null);
      } catch {
        if (!quiet) setMsg({ tone: "error", text: "Não foi possível carregar o histórico. Tente novamente." });
      }
    });
  }
  const loadRef = React.useRef(loadEarlier);
  const oldestRef = React.useRef<string | null>(null);
  React.useEffect(() => { loadRef.current = loadEarlier; });
  const topRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = topRef.current;
    const root = historyRef.current;
    if (!el || !root || !cursor) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting) && !firstScroll.current) loadRef.current(); }, { root, rootMargin: "400px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor]);

  // Conexão por QR-Code: quando o LegalOS não tem mais nada antigo, pede ao celular (as mensagens chegam em segundos).
  const [phoneAsk, setPhoneAsk] = React.useState<"idle" | "asking" | "waiting" | "done">("idle");
  const askPhone = () => {
    setPhoneAsk("asking");
    void requestOlderFromPhoneAction(chat.id).then((r) => {
      if (!r.ok) {
        setPhoneAsk("idle");
        setMsg({ tone: "error", text: r.message ?? "Não foi possível pedir as mensagens ao celular." });
        return;
      }
      setMsg(null);
      setPhoneAsk("waiting");
      pollPhone();
    });
  };
  const pollTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  React.useEffect(() => () => clearTimeout(pollTimer.current), []);
  const pollPhone = () => {
    pollTimer.current = setTimeout(() => {
      void olderRequestStatusAction(chat.id).then((r) => {
        const status = r.ok ? r.data : undefined;
        if (status?.state === "waiting") return pollPhone();
        setPhoneAsk("done");
        if (status?.state === "received") {
          const id = oldestRef.current;
          if (id) loadRef.current(id, true);
          router.refresh();
          setMsg({ tone: "success", text: status.count === 1 ? "1 mensagem antiga chegou do celular." : `${status.count} mensagens antigas chegaram do celular.` });
        } else if (status?.state === "nothing") {
          setMsg({ tone: "success", text: "O celular respondeu: não há mensagens mais antigas nesta conversa." });
        } else {
          setMsg({ tone: "error", text: "O celular não respondeu. Confira se ele está ligado e com internet e tente de novo." });
        }
      }).catch(() => { setPhoneAsk("done"); setMsg({ tone: "error", text: "Não foi possível conferir o pedido. Recarregue a conversa." }); });
    }, 3000);
  };

  const visibleMessages = history
    ? Array.from(new Map([...history.messages, ...messages].map((message) => [message.id, message])).values())
        // Mensagens antigas vindas do celular depois do histórico carregado entram na ordem certa.
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    : messages;
  const oldestVisible = visibleMessages[0]?.id ?? null;
  React.useEffect(() => { oldestRef.current = oldestVisible; }, [oldestVisible]);
  const viewerItems: ViewerItem[] = visibleMessages.flatMap((m) => {
    if (!m.hasMedia || m.direction === "NOTE" || m.type === "sticker") return [];
    const kind = m.type === "image" || m.mediaMime?.startsWith("image/") ? "image" : m.type === "video" || m.mediaMime?.startsWith("video/") ? "video" : null;
    return kind ? [{ id: m.id, kind, src: `/api/whatsapp/media/${m.id}`, name: m.mediaName, caption: currentText(m), author: m.direction === "OUT" ? m.authorName ?? "Você" : chat.title, at: m.createdAt }] : [];
  });
  const contact = { name: chat.title, photoId: chat.profilePhoto ? chat.id : undefined };
  const archiveOpts: ArchiveOpts | undefined = chat.canWrite && chat.can.documents ? { client: chat.client, onDone: setMsg } : undefined;
  const [recording, setRecording] = React.useState(false);
  const grouped: { key: string; label: string; items: MessageView[] }[] = [];
  for (const m of visibleMessages) {
    if (embedded && m.direction === "NOTE") continue;
    const k = dayKey(m.createdAt, timeZone);
    const last = grouped[grouped.length - 1];
    if (last && last.key === k) last.items.push(m);
    else grouped.push({ key: k, label: dayLabel(m.createdAt, timeZone), items: [m] });
  }
  const autosize = () => { const el = taRef.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 160)}px`; };
  React.useEffect(autosize, [text]);
  const addEmoji = (e: string) => { setText((t) => t + e); taRef.current?.focus(); };
  const assignee = team.find((u) => u.id === chat.assignedToId);
  const open = chat.status === "OPEN";

  const controls = chat.canWrite ? (
    <div className="space-y-2 border-b border-border px-3 py-3" data-testid="wa-controls">
      <Select aria-label="Situação do atendimento" value={chat.serviceStatus??chat.status} disabled={pending} onChange={e=>run(()=>serviceStatusAction(chat.id,e.target.value))}>{SERVICE_STATUSES.map(s=><option key={s} value={s}>{SERVICE_STATUS_LABEL[s]}</option>)}</Select>
      {chat.bot ? <BotSwitch conversationId={chat.id} initial={chat.bot.on} office={chat.bot.office} manage={chat.canSyncTemplates} onMsg={setMsg} /> : null}
      <ManualCallForm conversationId={chat.id}/>
      <BlockContact key={String(!!chat.blocked)} conversationId={chat.id} blocked={!!chat.blocked} onMsg={setMsg} />
      <h3 className="text-xs font-semibold uppercase tracking-wide text-primary-text">Responsável</h3>
      <div className="grid grid-cols-1 gap-2">
        <Select aria-label="Responsável" value={chat.assignedToId ?? ""} disabled={pending} onChange={(e) => run(() => assignAction(chat.id, e.target.value || null))} className="h-9 text-sm">
          <option value="">Sem responsável</option>
          {team.map((u) => (
            <option key={u.id} value={u.id}>{u.name}{u.id === chat.me ? " (eu)" : ""}</option>
          ))}
        </Select>
        {queues.length > 0 ? (
          <Select aria-label="Fila" data-testid="wa-queue-select" value={chat.queueId ?? ""} disabled={pending} onChange={(e) => run(() => transferQueueAction(chat.id, e.target.value || null))} className="h-9 text-sm">
            <option value="">Sem fila</option>
            {queues.map((q) => (
              <option key={q.id} value={q.id}>{q.name}</option>
            ))}
          </Select>
        ) : null}
      </div>
    </div>
  ) : null;

  const informationPanel = side ? (
    <SidePanel
          chatId={chat.canWrite ? chat.id : undefined}
          title={chat.title}
          phone={chat.phone}
          data={side}
          actionsSignal={panelN}
          controls={controls}
          extras={extras || tools ? <>{extras ? <ConversationExtras d={extras} /> : null}{tools ? <ConversationTools d={tools} /> : null}</> : null}
          meta={chat.canWrite && meta ? <MetaPanel key={JSON.stringify([meta.selected, meta.values])} chatId={chat.id} labels={meta.labels} selected={meta.selected} fields={meta.fields} values={meta.values} onMsg={setMsg} /> : null}
          actions={chat.canWrite ? <ChatActions timeZone={timeZone} key={`${panel?.kind ?? "-"}:${panel?.messageId ?? ""}:${panelN}`} chatId={chat.id} title={chat.title} links={links} targetCaseId={targetCaseId} setTargetCaseId={setTargetCaseId} can={chat.can} team={team} me={chat.me} panel={panel} setPanel={openPanel} onMsg={setMsg} /> : <p className="px-3 pb-3 text-xs text-muted">Sem permissão para criar a partir da conversa.</p>}
        />
  ) : null;

  return (
    <TimeZoneContext.Provider value={timeZone}>
    <div className="relative flex h-full min-h-0 min-w-0 flex-1" data-testid="wa-chat-wrap">
      <div className={`h-full min-h-0 min-w-0 flex-1 flex-col ${detailsOpen && side ? "hidden min-[1440px]:flex" : "flex"}`} data-testid="wa-chat" ref={chatBox} tabIndex={-1} onKeyDown={backToList}>
        <div className="flex min-h-[60px] shrink-0 items-center gap-2 border-b border-border bg-[var(--wa-bar)] px-3 py-2 sm:gap-3 sm:px-4">
          {!embedded ? <Link href={chat.backHref ?? "/atendimento"} aria-label="Voltar às conversas" className="rounded-full p-1.5 hover:bg-surface-2 lg:hidden"><ArrowLeft className="h-5 w-5" aria-hidden /></Link> : null}
          <Avatar name={chat.title} size={40} conversationId={chat.profilePhoto ? chat.id : undefined} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{chat.title}</div>
            <div className="truncate text-xs text-muted">
              {chat.phone}
              {!embedded && (chat.client ? <> · <Link className="underline" href={`/clientes/${chat.client.id}`}>{chat.client.name}</Link></> : " · cliente não vinculado")}
              {embedded && assignee ? ` · ${assignee.name}` : ""}
            </div>
            {!embedded ? (
              <div className="flex min-w-0 items-center gap-1 text-xs" data-testid="wa-assignee">
                <span className="truncate text-muted">Responsável: {assignee?.name ?? "ninguém"}</span>
                {chat.canWrite ? (
                  <Menu label="Passar conversa" align="left" panelClassName="max-h-64 w-60 overflow-y-auto" trigger={<span className="whitespace-nowrap font-semibold text-primary-text underline">· Passar</span>}>
                    {(close) => [{ id: "", name: "Ninguém (sem responsável)" }, ...team].filter((u) => u.id !== (chat.assignedToId ?? "")).map((u) => (
                      <button key={u.id} role="menuitem" type="button" disabled={pending} className="block w-full rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => { close(); run(() => assignAction(chat.id, u.id || null)); }}>
                        {u.name}{u.id === chat.me ? " (eu)" : ""}
                      </button>
                    ))}
                  </Menu>
                ) : null}
              </div>
            ) : null}
          </div>
          {!embedded ? <span className={`hidden rounded px-2 py-1 text-[11px] font-bold uppercase tracking-wide sm:inline ${open ? "bg-primary text-primary-fg" : "bg-surface-3 text-muted"}`} data-testid="wa-status">{SERVICE_STATUS_LABEL[(chat.serviceStatus??chat.status) as ServiceStatus]??chat.status}</span> : null}
          {side ? (
            <>
              <Button size="sm" variant="ghost" ref={showDetails} className="min-[1440px]:hidden" aria-controls={detailsId} aria-expanded={detailsOpen === true} aria-label="Detalhes da conversa" onClick={() => { setDetailsOpen(true); requestAnimationFrame(() => closeDetails.current?.focus()); }}>
                <PanelRight className="size-4" aria-hidden />
              </Button>
              <Button size="sm" variant="ghost" ref={toggleDesktopDetails} className="hidden min-[1440px]:inline-flex" aria-controls={detailsId} aria-expanded={detailsOpen !== false} aria-label="Detalhes da conversa" onClick={() => setDetailsOpen(detailsOpen === false)}>
                <PanelRight className="size-4" aria-hidden />
              </Button>
            </>
          ) : null}
          {!embedded && chat.canWrite ? (
            <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => setStatusAction(chat.id, open ? "CLOSED" : "OPEN"))}>
              {open ? "Encerrar" : "Reabrir"}
            </Button>
          ) : null}
        </div>

        {chat.limitation ? <Link href={chat.limitation.href} className="shrink-0 border-b border-border bg-warning-bg px-4 py-1 text-xs font-medium text-warning hover:underline" data-testid="wa-limitation">{chat.limitation.text}</Link> : null}

        {!embedded && chat.canWrite && chat.canLinkClient && !chat.client ? (
          <div className="space-y-2 border-b border-border bg-surface p-3 text-sm [@media(max-height:560px)]:py-1.5">
            {/* tela baixa (celular deitado): a busca só abre quando pedida */}
            {!linking ? <Button size="sm" variant="secondary" className="hidden [@media(max-height:560px)]:inline-flex" onClick={() => setLinking(true)}>Vincular</Button> : null}
            <div className={`flex gap-2 ${linking ? "" : "[@media(max-height:560px)]:hidden"}`}>
              <Input aria-label="Buscar cliente" placeholder="Vincular a um cliente (nome ou CPF/CNPJ)" value={q} onChange={(e) => setQ(e.target.value)} />
              <Button size="sm" variant="secondary" loading={pending} onClick={() => start(async () => { const r = await searchClientsAction(q); setFound(r.data ?? []); })}>Buscar</Button>
            </div>
            {found.map((c) => (
              <button key={c.id} type="button" className="mr-2 rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-2" onClick={() => run(() => linkClientAction(chat.id, c.id), () => setFound([]))}>{c.name}</button>
            ))}
          </div>
        ) : null}

        {!embedded && !side ? (
          <>
            {chat.canWrite ? <ChatActions timeZone={timeZone} key={`${panel?.kind ?? "-"}:${panel?.messageId ?? ""}:${panelN}`} chatId={chat.id} title={chat.title} links={links} targetCaseId={targetCaseId} setTargetCaseId={setTargetCaseId} can={chat.can} team={team} me={chat.me} panel={panel} setPanel={openPanel} onMsg={setMsg} /> : null}
            {chat.canWrite && meta ? <MetaPanel key={JSON.stringify([meta.selected, meta.values])} chatId={chat.id} labels={meta.labels} selected={meta.selected} fields={meta.fields} values={meta.values} onMsg={setMsg} /> : null}
          </>
        ) : null}

        <MediaViewerProvider items={viewerItems}>
        <div className="relative min-h-0 flex-1">
        <div ref={historyRef} onScroll={onScroll} className="wa-scroll wa-wallpaper absolute inset-0 overflow-y-auto px-3 py-3 sm:px-[5%] lg:px-[7%]" data-testid="wa-messages" role="log" aria-label="Mensagens da conversa" aria-relevant="additions">
          <div ref={topRef} aria-hidden className="h-px" />
          {cursor ? (
            <div className="flex justify-center py-2">
              <Button size="sm" variant="secondary" className="rounded-full shadow-sm" loading={loadingHistory} onClick={() => loadEarlier()}>Carregar mensagens anteriores</Button>
            </div>
          ) : chat.profilePhoto && grouped.length > 0 ? (
            <div className="flex flex-col items-center gap-1 py-2 text-center">
              {phoneAsk === "waiting" ? <p className="rounded-lg bg-[var(--wa-chip)] px-3 py-1.5 text-xs text-muted shadow-sm">Pedido enviado ao celular. As mensagens antigas aparecem em alguns segundos (o celular precisa estar ligado e com internet).</p> : (
                <Button size="sm" variant="secondary" className="rounded-full shadow-sm" loading={phoneAsk === "asking"} onClick={askPhone} data-testid="wa-fetch-phone-history">
                  <History className="mr-1.5 size-4" aria-hidden />{phoneAsk === "done" ? "Buscar ainda mais antigas no celular" : "Buscar mensagens mais antigas no celular"}
                </Button>
              )}
            </div>
          ) : null}
          {grouped.length === 0 ? <p className="mx-auto mt-6 w-fit rounded-lg bg-[var(--wa-chip)] px-3 py-1.5 text-sm text-muted shadow-sm">Sem mensagens ainda.</p> : null}
          {grouped.map((g) => (
            <div key={g.key}>
              <div className="sticky top-1 z-[2] flex justify-center py-2"><span className="rounded-lg bg-[var(--wa-chip)] px-3 py-1 text-[12.5px] text-muted shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">{g.label}</span></div>
              {g.items.map((m, i) => <Bubble key={m.id} m={m} contact={contact} archive={archiveOpts} first={!sameRun(g.items[i - 1], m)} transcript={transcripts?.[m.id]} canTranscribe={canTranscribe} resend={chat.canWrite && !chat.numberOff && !chat.blocked && chat.windowOpen && canResend(m) ? <ResendButton messageId={m.id} carrier={carrier} onMsg={setMsg} /> : undefined} actions={(!embedded || chat.can.documents) && chat.canWrite && m.direction !== "NOTE" ? <MessageActions messageId={m.id} excerpt={currentText(m) ?? ""} hasMedia={m.hasMedia} links={links} targetCaseId={targetCaseId} can={chat.can} onPanel={openPanel} onDone={setMsg} /> : undefined} />)}
            </div>
          ))}
          {outgoing.map((o) => (
            <div key={o.id} className="mt-1 flex justify-end" data-testid="wa-pending" data-status={o.failed ? "failed" : "sending"}>
              <div className="max-w-[80%] rounded-lg border border-border bg-surface px-3 py-2 text-sm shadow-sm">
                <p className="whitespace-pre-wrap break-words">{o.body}</p>
                {o.failed ? (
                  <p role="alert" className="mt-1 text-right text-[11px] text-danger">Falhou. <button type="button" className="font-medium underline" disabled={pending} onClick={o.retry}>Tentar de novo</button> · <button type="button" className="underline" onClick={o.discard}>Descartar</button></p>
                ) : <p className="mt-1 text-right text-[11px] text-muted">Enviando…</p>}
              </div>
            </div>
          ))}
          <div className="h-2" />
        </div>
        {!atBottom ? (
          <button type="button" onClick={toBottom} aria-label="Ir para as mensagens mais recentes" className="absolute bottom-4 right-4 z-[3] flex h-10 w-10 items-center justify-center rounded-full bg-[var(--wa-chip)] text-muted shadow-md hover:text-fg">
            <ChevronDown className="h-5 w-5" aria-hidden />
            {unseen > 0 ? <span className="absolute -top-1.5 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-fg">{unseen}</span> : null}
          </button>
        ) : null}
        </div>
        </MediaViewerProvider>

        {msg ? <div className="border-t border-border bg-surface px-4 py-4"><Alert tone={msg.tone}>{msg.text}</Alert></div> : null}
        {held && held.chatId === chat.id ? (
          <div className="space-y-2 border-t border-border bg-surface px-4 py-4" data-testid="document-held">
            <Alert tone="error">{held.message} Nada foi enviado.</Alert>
            <Input aria-label="Motivo para enviar mesmo assim" placeholder="Motivo para enviar mesmo assim (fica registrado)" maxLength={500} value={heldReason} onChange={(e) => setHeldReason(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setHeld(null)}>Não enviar</Button>
              <Button size="sm" variant="ghost" disabled={heldReason.trim().length < 5} onClick={() => void upload(held.file, false, false, held.caption, heldReason.trim())}>Enviar mesmo assim</Button>
            </div>
          </div>
        ) : null}

        {chat.canWrite ? (
          <div className={`space-y-2 bg-[var(--wa-bar)] px-3 py-2.5 sm:px-4 ${embedded && !chat.windowOpen ? "max-h-[55%] overflow-y-auto" : ""}`}>
            {chat.blocked && !note ? <p className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning" data-testid="wa-blocked">Contato bloqueado: nada é enviado a ele. Para desbloquear, use “Desbloquear contato” nos detalhes da conversa, na tela de Atendimento.</p> : null}
            {chat.numberOff && !note ? <p className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning" data-testid="wa-number-off">Este número está desligado: não é possível enviar mensagens por ele.</p> : null}
            {!chat.windowOpen && !note && !chat.numberOff && !chat.blocked ? (
              <div className="space-y-2 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning [@media(max-height:560px)]:space-y-1 [@media(max-height:560px)]:p-1.5 [@media(max-height:560px)]:text-xs" data-testid="wa-window-closed">
                <p className="hidden [@media(max-height:560px)]:block">Passaram 24 horas: só é possível enviar um modelo aprovado.</p>
                <p className="[@media(max-height:560px)]:hidden">Faz mais de 24 horas que o cliente não escreve. Nesse caso o WhatsApp só deixa enviar uma mensagem pronta, aprovada antes (um “modelo”). Se o cliente responder, você volta a escrever normalmente.</p>
                <div className="flex flex-wrap gap-2">
                  {chat.canSyncTemplates ? <Button size="sm" variant="secondary" loading={pending} onClick={() => run(async () => {
                    const r = await syncTemplatesAction();
                    if (r.ok) setMsg({ tone: "success", text: r.data?.approved ? `Modelos atualizados: ${r.data.approved} ${plural(r.data.approved, "aprovado", "aprovados")}.` : "Busca concluída, mas não há modelo aprovado. Crie ou aguarde a aprovação em Configurações do WhatsApp." });
                    return r;
                  }, undefined, undefined, true)}>Buscar modelos agora</Button> : null}
                  {chat.phone.startsWith("+") ? <a className={buttonVariants({ size: "sm", variant: "secondary" })} href={`tel:${chat.phone.replace(/[^\d+]/g, "")}`}>Ligar para o cliente</a> : null}
                </div>
                {templates.length === 0 ? <p>Nenhum modelo aprovado disponível.{chat.canSyncTemplates ? "" : " Peça a um administrador para buscar os modelos."}</p> : (
                  <div className="space-y-2">
                    <Select aria-label="Modelo" value={tpl} onChange={(e) => { setTpl(e.target.value); setParams(Array(templates.find((t) => t.id === e.target.value)?.variableCount ?? 0).fill("")); }}>
                      <option value="">Escolha um modelo…</option>
                      {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                    </Select>
                    {selTpl ? <p className="whitespace-pre-wrap rounded bg-surface p-2 text-xs text-fg">{selTpl.body}</p> : null}
                    {params.map((p, i) => <Input key={i} aria-label={`Variável ${i + 1}`} placeholder={`Valor de {{${i + 1}}}`} value={p} onChange={(e) => setParams(params.map((x, j) => (j === i ? e.target.value : x)))} />)}
                    <Button size="sm" disabled={!selTpl} loading={pending} onClick={() => run(async () => {
                      const r = await sendTemplateAction(chat.id, tpl, params);
                      if (r.ok && r.data?.status === "FAILED") return { ok: false, message: `A Meta não aceitou o modelo: ${r.data.error ?? "sem detalhe"}` };
                      return r;
                    }, () => { setTpl(""); setParams([]); })}>Enviar modelo</Button>
                  </div>
                )}
              </div>
            ) : null}
            {chat.windowOpen && chat.windowClosesAt && !chat.blocked ? <p className="text-[11px] text-muted">Janela de resposta aberta até {fmt(chat.windowClosesAt, timeZone)}.</p> : null}
            {quickMatch.length ? (
              <div className="flex flex-wrap gap-2">
                {quickMatch.map((r) => <button key={r.id} type="button" className="rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-2" onClick={() => setText(r.body)}>/{r.shortcut} — {r.title}</button>)}
              </div>
            ) : null}
            {docToSend && !note && chat.windowOpen && !chat.numberOff && !chat.blocked ? <ConfirmDocumentSend document={docToSend} to={chat.title} pending={sendingDoc || pending} onConfirm={() => void sendDocument(docToSend)} onCancel={() => setDocToSend(null)} /> : null}
            {!embedded ? <label className="flex w-fit items-center gap-2 rounded-full border border-border px-2.5 py-0.5 text-xs"><input type="checkbox" checked={note} onChange={(e) => setNote(e.target.checked)} /> Nota interna</label> : null}
            {((chat.windowOpen && !chat.numberOff && !chat.blocked) || note) ? (
              <div className="flex items-end gap-1">
                {!recording ? <>
                <EmojiPicker onPick={addEmoji} disabled={pending} />
                {quick.length > 0 && !note ? (
                  <Menu label="Respostas rápidas" align="left" panelClassName="bottom-full mb-2 mt-0 max-h-64 w-72 overflow-y-auto" trigger={<span className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-surface-3"><Zap className="h-5 w-5" aria-hidden /></span>}>
                    {(close) => quick.map((r) => (
                      <button key={r.id} role="menuitem" type="button" className="block w-full rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => { setText(r.body); close(); taRef.current?.focus(); }}>
                        <span className="font-medium">/{r.shortcut}</span> <span className="text-muted">— {r.title}</span>
                      </button>
                    ))}
                  </Menu>
                ) : null}
                {!note ? (
                  <>
                    <input ref={fileRef} type="file" className="hidden" aria-label="Anexar arquivo" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
                    <button type="button" aria-label="Anexar" title="Anexar arquivo" disabled={pending} onClick={() => fileRef.current?.click()} className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-surface-3 disabled:opacity-50"><Paperclip className="h-5 w-5" aria-hidden /></button>
                    {chat.client && chat.can.documents ? <ClientDocumentsMenu clientId={chat.client.id} onPick={setDocToSend} /> : null}
                  </>
                ) : null}
                <div className={`flex min-w-0 flex-1 items-end rounded-lg px-1 ${note ? "border border-warning/50 bg-warning-bg" : "bg-[var(--wa-input)]"}`}>
                <textarea
                  ref={taRef}
                  aria-label={note ? "Nota interna" : "Mensagem"}
                  rows={1}
                  className="max-h-40 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-[15px] leading-5 outline-none placeholder:text-muted"
                  placeholder={note ? "Nota interna (o cliente não vê)" : "Digite uma mensagem"}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
                />
                </div>
                </> : null}
                {(text.trim() || note) && !recording ? (
                  <button type="button" aria-label={note ? "Salvar nota" : "Enviar"} title={note ? "Salvar nota" : "Enviar"} disabled={pending || !text.trim()} onClick={submit} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg hover:bg-primary-hover disabled:opacity-50"><SendHorizontal className="h-5 w-5" aria-hidden /></button>
                ) : (
                  <VoiceRecorder disabled={pending} onSend={(file, voice) => void upload(file, true, voice)} onError={(text) => setMsg({ tone: "error", text })} onRecordingChange={setRecording} />
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {side ? (
        <div id={detailsId} data-chat-info-panel={detailsOpen !== false ? "" : undefined} className={`h-full min-h-0 w-full shrink-0 flex-col bg-surface min-[1440px]:w-[var(--chat-details-width)] min-[1440px]:border-l min-[1440px]:border-border ${detailsOpen === false ? "hidden" : detailsOpen ? "flex" : "hidden min-[1440px]:flex"}`}>
          <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
            <h2 className="text-sm font-semibold">Detalhes da conversa</h2>
            <Button ref={closeDetails} variant="ghost" size="sm" aria-label="Fechar detalhes" onClick={hideDetails}>
              <X className="size-4" aria-hidden />
            </Button>
          </div>
          <div className="min-h-0 flex-1">{informationPanel}</div>
        </div>
      ) : null}
    </div>
    </TimeZoneContext.Provider>
  );
}

export function StatusBadge({ open, unread }: { open: boolean; unread: number }) {
  return unread > 0 ? <Badge tone="info">{unread}</Badge> : open ? null : <Badge>Encerrada</Badge>;
}
