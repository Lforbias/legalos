"use client";
import { RedactImage } from "./redact";

import { MessageSquareWarning, Paperclip, X } from "lucide-react";
import { usePathname } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/form";
import { KnownIssues } from "./known-issues";
import { cn } from "@/lib/utils";
import { sendFeedbackAction } from "./actions";
import {
  FEEDBACK_ATTACHMENT_MAX_BYTES,
  FEEDBACK_DESCRIPTION_MAX,
  FEEDBACK_DESCRIPTION_MIN,
  FEEDBACK_KIND_LABEL,
  FEEDBACK_KINDS,
  type FeedbackKind,
} from "./constants";

/**
 * Telas de "aplicativo de mensagens" (Chat e Cowork): a caixa de escrever ocupa o rodapé e muda de altura, então o botão
 * flutuante some ali e o reporte fica no menu "Ajuda e suporte" do topo (que funciona em todas as telas).
 */
const NO_FLOATING_PATHS = ["/atendimento", "/cowork"];

/** Evento que abre o painel de reporte a partir de outro lugar (ex.: menu "Ajuda e suporte"). */
export const OPEN_FEEDBACK_EVENT = "legalos:open-feedback";
export function openFeedback() {
  window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));
}

/** Reduz capturas de tela grandes no próprio navegador (JPEG, lado maior até 1920 px) para caber no limite do envio. */
async function shrinkImage(file: File): Promise<File> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size <= FEEDBACK_ATTACHMENT_MAX_BYTES) return file;
  const bitmap = await createImageBitmap(file);
  let max = 1920;
  for (let attempt = 0; attempt < 5; attempt++) {
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82 - attempt * 0.1));
    if (blob && blob.size <= FEEDBACK_ATTACHMENT_MAX_BYTES) {
      return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "captura"}.jpg`, { type: "image/jpeg" });
    }
    max = Math.round(max * 0.75);
  }
  return file;
}

function clientContext() {
  const dark = document.documentElement.classList.contains("dark") || document.documentElement.dataset.theme === "dark";
  return {
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    screen: `${window.screen.width}x${window.screen.height}`,
    pixelRatio: Math.round(window.devicePixelRatio * 100) / 100,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: navigator.language,
    platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform,
    clientTime: new Date().toISOString(),
    theme: dark ? "escuro" : "claro",
  };
}

/**
 * Botão "Reportar problema / sugerir melhoria", presente em todas as telas logadas do escritório.
 * `variant="floating"`: fixo no canto inferior direito; `variant="inline"`: link para cabeçalhos (ex.: área de trabalho).
 */
export function FeedbackButton({ organizationName, userName, variant = "floating" }: { organizationName: string; userName: string; variant?: "floating" | "inline" }) {
  const pathname = usePathname();
  const dialog = React.useRef<HTMLDialogElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const [kind, setKind] = React.useState<FeedbackKind>("PROBLEM");
  const [description, setDescription] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [pageUrl, setPageUrl] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[] | undefined>>({});
  const [sent, setSent] = React.useState(false);
  /** O conteúdo do painel só existe no DOM enquanto está aberto (não polui a página nem a árvore de acessibilidade). */
  const [isOpen, setIsOpen] = React.useState(false);

  const hideFloating = NO_FLOATING_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  function open() {
    setPageUrl(`${window.location.pathname}${window.location.search}`);
    setSent(false);
    setError("");
    setFieldErrors({});
    setIsOpen(true);
  }
  function close() {
    dialog.current?.close();
  }
  // abre depois de renderizar o conteúdo, para o foco cair no primeiro campo
  React.useEffect(() => {
    if (isOpen && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [isOpen]);
  const onOpenRequest = React.useEffectEvent(() => {
    if (!isOpen) open();
  });
  React.useEffect(() => {
    const onOpen = () => onOpenRequest();
    window.addEventListener(OPEN_FEEDBACK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_FEEDBACK_EVENT, onOpen);
  }, []);
  function reset() {
    setKind("PROBLEM");
    setDescription("");
    setFile(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function pick(f: File | null) {
    setFieldErrors((e) => ({ ...e, file: undefined }));
    if (!f) return setFile(null);
    const ready = await shrinkImage(f).catch(() => f);
    if (ready.size > FEEDBACK_ATTACHMENT_MAX_BYTES) {
      setFieldErrors((e) => ({ ...e, file: ["O anexo pode ter no máximo 900 KB. Para PDFs grandes, descreva o problema e envie só a página que importa."] }));
      if (fileInput.current) fileInput.current.value = "";
      return setFile(null);
    }
    setFile(ready);
  }

  /** Colar (Ctrl/Cmd+V) uma captura de tela direto no formulário. */
  function onPaste(e: React.ClipboardEvent) {
    const item = Array.from(e.clipboardData.items).find((i) => i.kind === "file" && i.type.startsWith("image/"));
    const pasted = item?.getAsFile();
    if (!pasted) return;
    e.preventDefault();
    const ext = pasted.type === "image/jpeg" ? "jpg" : pasted.type === "image/webp" ? "webp" : "png";
    void pick(new File([pasted], `captura-de-tela.${ext}`, { type: pasted.type }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (description.trim().length < FEEDBACK_DESCRIPTION_MIN) {
      setFieldErrors({ description: ["Descreva o problema ou a sugestão (mínimo de 5 caracteres)."] });
      return;
    }
    setPending(true);
    setError("");
    setFieldErrors({});
    const fd = new FormData();
    fd.set("kind", kind);
    fd.set("description", description);
    fd.set("pageUrl", pageUrl || `${window.location.pathname}${window.location.search}`);
    fd.set("client", JSON.stringify(clientContext()));
    if (file) fd.set("file", file);
    const r = await sendFeedbackAction(fd).catch(() => ({ ok: false as const, message: "Não foi possível enviar agora. Verifique a conexão e tente de novo.", fieldErrors: undefined }));
    setPending(false);
    if (!r.ok) {
      setError(r.message ?? "Não foi possível enviar.");
      setFieldErrors(r.fieldErrors ?? {});
      return;
    }
    reset();
    setSent(true);
  }

  return (
    <>
      {variant === "floating" ? (hideFloating ? null : (
        <button
          type="button"
          onClick={open}
          aria-haspopup="dialog"
          title="Reportar problema ou sugerir melhoria"
          data-testid="feedback-button"
          className={cn(
            "fixed bottom-3 right-3 z-30 hidden h-10 items-center gap-2 rounded-full border border-border bg-surface/95 px-3 text-sm text-muted shadow-lg backdrop-blur transition hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary motion-reduce:transition-none sm:bottom-5 sm:right-5 sm:inline-flex print:hidden [@media(max-height:520px)]:hidden!",
          )}
        >
          <MessageSquareWarning className="h-4 w-4 shrink-0" aria-hidden />
          <span className="sr-only 2xl:not-sr-only">Reportar problema</span>
        </button>
      )) : (
        <button type="button" onClick={open} aria-haspopup="dialog" data-testid="feedback-button" className="inline-flex items-center gap-2 text-xs text-muted transition hover:text-fg">
          <MessageSquareWarning className="h-3.5 w-3.5" aria-hidden />
          Reportar problema
        </button>
      )}

      <dialog
        ref={dialog}
        aria-labelledby="feedback-title"
        onPaste={onPaste}
        onClose={() => setIsOpen(false)}
        onClick={(e) => {
          if (e.target === dialog.current && !pending) close(); // clique fora do cartão fecha
        }}
        className="m-auto max-h-[calc(100dvh-24px)] w-[min(520px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/40"
        data-testid="feedback-dialog"
      >
        {isOpen ? (
        <>
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <h2 id="feedback-title" className="text-base font-semibold">Reportar problema ou sugerir melhoria</h2>
            <p className="mt-0.5 text-xs text-muted">Vai direto para a equipe do LegalOS.</p>
          </div>
          <button type="button" onClick={close} aria-label="Fechar" className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-fg">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {sent ? (
          <div className="space-y-4 px-5 py-5">
            <Alert tone="success" data-testid="feedback-sent">
              Recebemos seu reporte. Obrigado! A equipe do LegalOS vai analisar e, se precisar de mais detalhes, entra em contato.
            </Alert>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setSent(false)}>Enviar outro</Button>
              <Button onClick={close}>Fechar</Button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4 px-5 py-5" noValidate>
            {error ? <Alert tone="error">{error}</Alert> : null}
            <fieldset>
              <legend className="mb-1.5 block text-[13px] font-medium text-fg/85">Tipo</legend>
              <div className="grid grid-cols-2 gap-2">
                {FEEDBACK_KINDS.map((k) => (
                  <label
                    key={k}
                    className={cn(
                      "flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm transition",
                      kind === k ? "border-primary bg-primary/10 font-medium text-primary-text" : "border-border text-muted hover:text-fg",
                    )}
                  >
                    <input type="radio" name="feedback-kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
                    {FEEDBACK_KIND_LABEL[k]}
                  </label>
                ))}
              </div>
            </fieldset>

            <KnownIssues />

            <Field
              label={kind === "PROBLEM" ? "O que aconteceu?" : "O que podemos melhorar?"}
              htmlFor="feedback-description"
              error={fieldErrors.description?.[0]}
              hint={kind === "PROBLEM" ? "Conte o que você tentou fazer, o que esperava e o que apareceu." : "Conte a ideia e como ela ajudaria no dia a dia do escritório."}
            >
              <Textarea
                id="feedback-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={5}
                maxLength={FEEDBACK_DESCRIPTION_MAX}
                required
                aria-invalid={Boolean(fieldErrors.description)}
                aria-describedby={fieldErrors.description ? "feedback-description-error" : undefined}
              />
            </Field>

            <div className="space-y-1.5">
              <p className="text-[13px] font-medium text-fg/85">Captura de tela ou anexo <span className="font-normal text-muted">(opcional)</span></p>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="feedback-file" className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 text-sm hover:bg-surface-3">
                  <Paperclip className="h-4 w-4" aria-hidden />
                  {file ? "Trocar arquivo" : "Escolher arquivo"}
                </label>
                <input
                  ref={fileInput}
                  id="feedback-file"
                  aria-label="Anexo do reporte (opcional)"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf"
                  className="sr-only"
                  onChange={(e) => void pick(e.target.files?.[0] ?? null)}
                />
                {file && file.type.startsWith("image/") ? <RedactImage key={file.name + file.size} file={file} onDone={(f) => void pick(f)} /> : null}
                {file ? (
                  <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted">
                    <span className="max-w-52 truncate" data-testid="feedback-file-name">{file.name}</span> ({Math.max(1, Math.round(file.size / 1024))} KB)
                    <button type="button" onClick={() => void pick(null).then(() => fileInput.current && (fileInput.current.value = ""))} aria-label="Remover anexo" className="rounded p-0.5 hover:text-fg">
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </span>
                ) : (
                  <span className="text-xs text-muted">ou cole uma captura aqui (Ctrl+V / ⌘+V)</span>
                )}
              </div>
              {fieldErrors.file?.[0] ? <p role="alert" className="text-xs text-danger">{fieldErrors.file[0]}</p> : <p className="text-xs text-muted">PNG, JPG, WEBP ou PDF, até 900 KB. Evite mostrar dados de clientes que não sejam necessários.</p>}
            </div>

            <details className="rounded-lg border border-border bg-surface-2/60 px-3 py-2 text-xs text-muted">
              <summary className="cursor-pointer select-none">Enviado junto automaticamente</summary>
              <ul className="mt-2 space-y-0.5">
                <li>Página: <span className="break-all text-fg">{pageUrl || pathname}</span></li>
                <li>Escritório: <span className="text-fg">{organizationName}</span></li>
                <li>Usuário: <span className="text-fg">{userName}</span></li>
                <li>Navegador, tamanho da tela, fuso horário, data e hora</li>
              </ul>
            </details>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close} disabled={pending}>Cancelar</Button>
              <Button type="submit" loading={pending} data-testid="feedback-submit">Enviar</Button>
            </div>
          </form>
        )}
        </>
        ) : null}
      </dialog>
    </>
  );
}
