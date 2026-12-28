"use client";

import { useConfirm } from "@/components/ui/confirm-action";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import type { ActionState } from "@/lib/validation/common";
import { deleteDriveAction, disconnectDriveAction, includeOldDocumentsInDriveAction, retryDriveFailuresAction, setDriveAutoSyncAction, pullFromDriveAction, saveDriveCredentialsAction, sendToDriveAction, setDossierLoadAction, setDriveEnabledAction, unlinkDriveAction, startOfficeImportAction, stopOfficeImportAction } from "./actions";
import { safeAction } from "@/lib/safe-action";
import { plural } from "@/lib/format/plural";
import { openFeedback } from "@/modules/feedback/feedback-button";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, okMsg?: string) =>
    start(async () => {
      setDone(null);
      const r = await safeAction(fn);
      if (!r.ok) setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
      else {
        setError(null);
        if (okMsg) setDone(okMsg);
        router.refresh();
      }
    });
  return { run, pending, error, done };
}

export function DriveSettingsPanel({ s }: { s: { vault: boolean; redirectUri: string; hasCredentials: boolean; clientId: string; connected: boolean; enabled: boolean; folderName: string; lastError: string | null } }) {
  const confirm = useConfirm();
  const { run, pending, error, done } = useRun();
  const [clientId, setClientId] = React.useState(s.clientId);
  const [clientSecret, setClientSecret] = React.useState("");
  const [folderName, setFolderName] = React.useState(s.folderName);
  const [clicked, setClicked] = React.useState("");
  if (!s.vault) return <Alert tone="warning">O cofre ainda não foi habilitado neste sistema (falta CERT_ENCRYPTION_KEY). Sem ele não dá para guardar as credenciais do Google.</Alert>;
  return (
    <div className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {s.lastError ? <Alert tone="warning">Último erro do Google: {s.lastError}</Alert> : null}
      {!s.hasCredentials ? <Button variant="secondary" onClick={() => openFeedback()}>Pedir ajuda para configurar</Button> : null}
      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">Configuração técnica (códigos do Google)</summary>
        <div className="mt-3 space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-muted">
            <li>No Google Cloud Console, crie (ou escolha) um projeto do escritório e ative a API do Google Drive.</li>
            <li>Em “Tela de consentimento OAuth”, configure o app (uso interno ou externo em teste) e adicione o escopo <code>.../auth/drive.file</code>.</li>
            <li>Em “Credenciais”, crie um “ID do cliente OAuth” do tipo Aplicativo da Web e cadastre como URI de redirecionamento autorizado: <code className="break-all">{s.redirectUri}</code></li>
            <li>Cole abaixo o Client ID e o Client Secret, guarde e clique em Conectar.</li>
          </ol>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Client ID" htmlFor="g-id">
              <Input id="g-id" autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
            </Field>
            <Field label="Client Secret" htmlFor="g-secret" hint={s.hasCredentials ? "Guardado e cifrado. Preencha só para trocar." : undefined}>
              <Input id="g-secret" type="password" autoComplete="new-password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
            </Field>
            <Field label="Pasta no Drive" htmlFor="g-folder" hint="Criada pelo LegalOS; ele só enxerga o que ele mesmo criar.">
              <Input id="g-folder" value={folderName} onChange={(e) => setFolderName(e.target.value)} />
            </Field>
          </div>
          <Button loading={pending && clicked === "save"} disabled={pending || !clientId || !clientSecret} onClick={() => { setClicked("save"); run(() => saveDriveCredentialsAction({ clientId, clientSecret, folderName }), "Credenciais guardadas (cifradas)."); }}>
            Guardar credenciais
          </Button>
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        {s.hasCredentials ? <a href="/api/integrations/google/start" className={buttonVariants({ variant: "secondary" })}>{s.connected ? "Reconectar ao Google" : "Conectar ao Google"}</a> : null}
        {s.connected ? (
          <Button variant={s.enabled ? "secondary" : "primary"} disabled={pending} loading={pending && clicked === "toggle"} onClick={() => { setClicked("toggle"); run(() => setDriveEnabledAction(!s.enabled)); }}>
            {s.enabled ? "Desligar" : "Ligar"} o Drive neste escritório
          </Button>
        ) : null}
        {s.connected ? (
          <Button variant="ghost" disabled={pending} loading={pending && clicked === "disconnect"} onClick={() => { setClicked("disconnect"); run(() => disconnectDriveAction(), "Desconectado e acesso revogado no Google."); }}>Desconectar</Button>
        ) : null}
        {s.hasCredentials ? (
          <Button
            variant="danger"
            disabled={pending} loading={pending && clicked === "delete"}
            onClick={async () => { setClicked("delete");
              if (!(await confirm.ask("Apagar as credenciais do Google deste escritório?", "Apagar credenciais", "Os arquivos já enviados continuam no seu Drive."))) return;
              run(() => deleteDriveAction(), "Credenciais apagadas.");
            }}
          >
            Apagar credenciais
          </Button>
        ) : null}
      </div>
      {confirm.dialog}
    </div>
  );
}

export function DriveAutoSyncPanel({ s }: { s: { autoSync: boolean; includesOld: boolean; notSentOld: number; pending: number; failed: number; lastError: string | null } }) {
  const [clicked, setClicked] = React.useState("");
  const confirm = useConfirm();
  const { run, pending, error, done } = useRun();
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Envio automático</p>
          <p className="text-xs text-muted">
            {s.autoSync ? "Ligado: cada documento novo (e cada nova versão) vai sozinho para a pasta do cliente / do processo em poucos minutos." : "Desligado: os documentos só vão ao Drive pelo botão na página de cada documento."}
          </p>
        </div>
        <Button size="sm" variant={s.autoSync ? "secondary" : "primary"} disabled={pending} loading={pending && clicked === "auto"} onClick={() => { setClicked("auto"); run(() => setDriveAutoSyncAction(!s.autoSync)); }}>
          {s.autoSync ? "Desligar envio automático" : "Ligar envio automático"}
        </Button>
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {s.autoSync ? (
        <ul className="space-y-1 text-xs text-muted">
          {s.pending > 0 ? <li>{s.pending} {plural(s.pending, "documento", "documentos")} na fila, aguardando envio ou nova tentativa.</li> : null}
          {s.failed > 0 ? (
            <li className="flex flex-wrap items-center gap-2 text-danger">
              {s.failed} {plural(s.failed, "documento", "documentos")} {plural(s.failed, "não foi enviado", "não foram enviados")} depois de várias tentativas{s.lastError ? ` (último erro: ${s.lastError})` : ""}.
              <Button size="sm" variant="secondary" disabled={pending} loading={pending && clicked === "retry"} onClick={() => { setClicked("retry"); run(() => retryDriveFailuresAction(), "Os documentos voltaram para a fila."); }}>Tentar de novo</Button>
            </li>
          ) : null}
          {!s.includesOld && s.notSentOld > 0 ? (
            <li className="flex flex-wrap items-center gap-2">
              {s.notSentOld} {plural(s.notSentOld, "documento", "documentos")} guardados antes de ligar o envio automático ainda não estão no Drive.
              <Button
                size="sm"
                variant="secondary"
                disabled={pending} loading={pending && clicked === "old"}
                onClick={async () => { setClicked("old");
                  if (!(await confirm.ask(`Enviar ao Drive os ${s.notSentOld} ${plural(s.notSentOld, "documento", "documentos")} que já ${plural(s.notSentOld, "estava guardado?", "estavam guardados?")}`, "Enviar ao Drive", "O envio vai aos poucos, em segundo plano. Processos sigilosos continuam fora."))) return;
                  run(() => includeOldDocumentsInDriveAction(), "Os documentos antigos entraram na fila e vão aos poucos.");
                }}
              >
                Enviar os antigos também
              </Button>
            </li>
          ) : null}
          {s.pending === 0 && s.failed === 0 && (s.includesOld || s.notSentOld === 0) ? <li>Tudo em dia.</li> : null}
        </ul>
      ) : null}
      {confirm.dialog}
    </div>
  );
}

export function DocumentDriveCard({ documentId, link, convertible }: { documentId: string; link: { webViewLink: string; isGoogleDoc: boolean; sentVersion: number } | null; convertible: boolean }) {
  const [clicked, setClicked] = React.useState("");
  const { run, pending, error, done } = useRun();
  return (
    <div className="space-y-2 text-sm">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {link ? (
        <p>
          Enviado (v{link.sentVersion}) — <a className="text-primary-text hover:underline" href={link.webViewLink} target="_blank" rel="noreferrer noopener">abrir no Google {link.isGoogleDoc ? "Docs" : "Drive"}</a>
        </p>
      ) : (
        <p className="text-muted">Ainda não enviado ao Drive.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {convertible ? (
          <Button size="sm" disabled={pending} loading={pending && clicked === "google"} onClick={() => { setClicked("google"); run(() => sendToDriveAction(documentId, true), "Enviado como Documento Google."); }}>Enviar para editar no Google Docs</Button>
        ) : null}
        <Button size="sm" variant="secondary" disabled={pending} loading={pending && clicked === "copy"} onClick={() => { setClicked("copy"); run(() => sendToDriveAction(documentId, false), "Enviado ao Drive."); }}>Enviar cópia ao Drive</Button>
        {link ? <Button size="sm" variant="secondary" disabled={pending} loading={pending && clicked === "pull"} onClick={() => { setClicked("pull"); run(() => pullFromDriveAction(documentId), "Nova versão criada a partir do Drive."); }}>Trazer edição de volta</Button> : null}
        {link ? <Button size="sm" variant="ghost" disabled={pending} loading={pending && clicked === "unlink"} onClick={() => { setClicked("unlink"); run(() => unlinkDriveAction(documentId)); }}>Esquecer ligação</Button> : null}
      </div>
      <p className="text-xs text-muted">Trazer de volta cria uma nova versão; a anterior fica guardada. Petições em revisão voltam a rascunho.</p>
    </div>
  );
}

export function OfficeImportPanel({ s }: { s: { folderId: string | null; readGranted: boolean; on: boolean; total: number; done: number; files: number; skipped: number; missing: string[]; lastError: string | null } }) {
  const { run, pending, error, done } = useRun();
  const [link, setLink] = React.useState(s.folderId ? `https://drive.google.com/drive/folders/${s.folderId}` : "");
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <p className="font-medium">Importar a pasta de clientes antiga</p>
      <p className="text-xs text-muted">Copia os arquivos (área / nome do cliente) para os Documentos de cada cliente; de lá vão para a pasta nova. A pasta antiga não é alterada.</p>
      <Field label="Link da pasta no Drive" htmlFor="g-source">
        <Input id="g-source" value={link} onChange={(e) => setLink(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {s.on ? (
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => stopOfficeImportAction())}>Pausar importação</Button>
        ) : (
          <Button size="sm" loading={pending} disabled={!link.trim()} onClick={() => run(() => startOfficeImportAction(link))}>Importar</Button>
        )}
        {s.folderId && !s.readGranted ? <a href="/api/integrations/google/start" className={buttonVariants({ size: "sm", variant: "secondary" })}>Autorizar leitura no Google</a> : null}
      </div>
      {s.folderId ? (
        <p className="text-xs text-muted">
          {!s.readGranted ? "Falta autorizar a leitura no Google." : s.total ? `${s.done} de ${s.total} ${plural(s.total, "pasta", "pastas")} vistas; ${s.files} ${plural(s.files, "arquivo importado", "arquivos importados")}.` : s.on ? "A importação começa em alguns minutos." : "Importação parada."}
          {s.skipped ? ` ${s.skipped} ${plural(s.skipped, "arquivo", "arquivos")} ${plural(s.skipped, "não aceito", "não aceitos")} (grandes demais ou formato não permitido).` : ""}
        </p>
      ) : null}
      {s.missing.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer">Pastas sem cliente com o mesmo nome ({s.missing.length}). Acerte o nome e clique em Importar de novo.</summary>
          <ul className="mt-1 text-muted">{s.missing.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </details>
      ) : null}
      {s.lastError ? <p className="text-xs text-danger">{s.lastError}</p> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
    </div>
  );
}

export function DossierLoadPanel({ s }: { s: { on: boolean; total: number; done: number; failed: number; lastError: string | null } }) {
  const confirm = useConfirm();
  const { run, pending, error, done } = useRun();
  const left = s.total - s.done;
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">Dossiês dos clientes</p>
          <p className="text-xs text-muted">
            {s.done} de {s.total} {plural(s.total, "cliente", "clientes")} com dossiê no Drive; esses se atualizam sozinhos. {s.on ? (left ? "Carga em andamento, poucos por vez." : "Carga concluída; clientes novos entram sozinhos.") : "Carga parada."}
          </p>
        </div>
        <Button
          size="sm"
          variant={s.on ? "secondary" : "primary"}
          loading={pending}
          onClick={async () => {
            if (!s.on && !(await confirm.ask(`Gravar no Google Drive o dossiê de ${left} ${plural(left, "cliente", "clientes")}?`, "Começar carga", "Vão cadastro, conversas, processos e financeiro. Senhas e processos sigilosos ficam de fora."))) return;
            run(() => setDossierLoadAction(!s.on));
          }}
        >
          {s.on ? "Pausar carga" : "Começar carga"}
        </Button>
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {s.failed > 0 ? <p className="text-xs text-danger">{s.failed} {plural(s.failed, "cliente", "clientes")} {plural(s.failed, "falhou", "falharam")} várias vezes{s.lastError ? ` (último erro: ${s.lastError})` : ""}. Pausar e começar de novo tenta outra vez.</p> : null}
      {confirm.dialog}
    </div>
  );
}
