/**
 * 3.0-F3b — cliente mínimo do Google Drive/Docs (OAuth 2 + Drive v3), SEM chave global:
 * cada escritório usa o próprio Client ID/Secret. Escopo único: `drive.file` (o app só enxerga o que ele mesmo criou).
 * Todas as chamadas recebem `fetch` injetável para testes; em produção usam o `fetch` global.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Leitura do que já existia no Drive (pasta de clientes do escritório). Só pedida quando essa pasta é cadastrada. */
export const DRIVE_READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
export const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
/** Tipos que o Google converte em Documento editável ao enviar. */
export const CONVERTIBLE_MIMES = new Set([DOCX_MIME, "application/msword", "application/vnd.oasis.opendocument.text", "text/plain", "text/html", "application/rtf"]);
export const isConvertible = (mime: string) => CONVERTIBLE_MIMES.has(mime.split(";")[0]!.trim().toLowerCase());
export const MAX_DRIVE_BYTES = 25 * 1024 * 1024;

export type FetchFn = typeof fetch;
export class DriveError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";

export function buildAuthUrl(p: { clientId: string; redirectUri: string; state: string; read?: boolean }): string {
  const q = new URLSearchParams({ client_id: p.clientId, redirect_uri: p.redirectUri, response_type: "code", scope: p.read ? `${DRIVE_SCOPE} ${DRIVE_READ_SCOPE}` : DRIVE_SCOPE, access_type: "offline", prompt: "consent", include_granted_scopes: "false", state: p.state });
  return `${AUTH_URL}?${q.toString()}`;
}

/** Sem limite, uma chamada pendurada trava o cron do Drive e a ação de quem está esperando. */
const API_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 60_000;

async function tokenCall(body: Record<string, string>, f: FetchFn) {
  let res: Response;
  try {
    res = await f(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  } catch {
    throw new DriveError("Não foi possível falar com o Google. Tente de novo em instantes.");
  }
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    const why = json.error === "invalid_client" ? "O Client ID ou o Client Secret foram recusados pelo Google." : json.error === "invalid_grant" ? "A autorização expirou ou foi revogada. Conecte de novo." : (json.error_description ?? json.error ?? `Falha ${res.status}`);
    throw new DriveError(why, res.status);
  }
  return json as { access_token: string; refresh_token?: string; scope?: string };
}

export async function exchangeCode(p: { clientId: string; clientSecret: string; code: string; redirectUri: string }, f: FetchFn = fetch) {
  const t = await tokenCall({ code: p.code, client_id: p.clientId, client_secret: p.clientSecret, redirect_uri: p.redirectUri, grant_type: "authorization_code" }, f);
  if (!t.refresh_token) throw new DriveError("O Google não devolveu a autorização permanente. Remova o acesso do app na conta Google e conecte de novo.");
  if (t.scope && !t.scope.split(" ").includes(DRIVE_SCOPE)) throw new DriveError("O consentimento não incluiu o acesso ao Drive (drive.file).");
  return { refreshToken: t.refresh_token, accessToken: t.access_token, read: !!t.scope?.split(" ").includes(DRIVE_READ_SCOPE) };
}

export async function refreshAccessToken(p: { clientId: string; clientSecret: string; refreshToken: string }, f: FetchFn = fetch): Promise<string> {
  return (await tokenCall({ client_id: p.clientId, client_secret: p.clientSecret, refresh_token: p.refreshToken, grant_type: "refresh_token" }, f)).access_token;
}

export async function revokeToken(token: string, f: FetchFn = fetch): Promise<void> {
  await f(REVOKE_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString(), signal: AbortSignal.timeout(API_TIMEOUT_MS) }).catch(() => undefined);
}

async function api(f: FetchFn, accessToken: string, url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    const transfer = url.startsWith(UPLOAD) || url.includes("alt=media") || url.includes("/export?");
    res = await f(url, { signal: AbortSignal.timeout(transfer ? TRANSFER_TIMEOUT_MS : API_TIMEOUT_MS), ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new DriveError("Não foi possível falar com o Google. Tente de novo em instantes.");
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
    // limite de uso do Google vem como 429 ou como 403 com o motivo: quem envia em lote precisa parar e voltar depois
    if (res.status === 429 || (res.status === 403 && j.error?.errors?.some((e) => /rateLimit/i.test(e.reason ?? "")))) throw new DriveError("O Google pediu para diminuir o ritmo. Tente de novo em alguns minutos.", 429);
    const msg = res.status === 401 ? "O Google recusou a autorização. Conecte de novo." : res.status === 403 ? "O Google negou o acesso (verifique se a API do Drive está ativada no projeto)." : res.status === 404 ? "Arquivo não encontrado no Drive (foi apagado ou não é mais acessível ao app)." : (j.error?.message ?? `Falha ${res.status} no Google Drive.`);
    throw new DriveError(msg, res.status);
  }
  return res;
}

const escapeQ = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Dono de uma subpasta criada pelo LegalOS (cliente ou processo): a pasta é achada pela marca, não pelo nome (o nome pode mudar). */
export type FolderOwner = { parentId: string; id: string; key?: "legalosClientId" | "legalosCaseId"; parentResourceKey?: string | null };

/** Localiza uma pasta acessível ao aplicativo ou cria uma nova no mesmo local. */
export async function ensureFolder(accessToken: string, name: string, f: FetchFn = fetch, owner?: FolderOwner): Promise<string> {
  const key = owner?.key ?? "legalosClientId";
  const location = owner
    ? `'${escapeQ(owner.parentId)}' in parents and appProperties has { key='${key}' and value='${escapeQ(owner.id)}' }`
    : `'root' in parents and name='${escapeQ(name)}'`;
  const q = `${location} and mimeType='${GOOGLE_FOLDER_MIME}' and trashed=false`;
  const keys = owner?.parentResourceKey ? { "X-Goog-Drive-Resource-Keys": `${owner.parentId}/${owner.parentResourceKey}` } : undefined;
  const found = (await (await api(f, accessToken, `${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1&spaces=drive${owner ? "&supportsAllDrives=true&includeItemsFromAllDrives=true" : ""}`, keys ? { headers: keys } : {})).json()) as { files?: { id: string }[] };
  if (found.files?.[0]) return found.files[0].id;
  const safeName = name.replace(/[\\/]/g, "-").replace(/\s+/g, " ").trim().slice(0, 150) || "Sem nome";
  const made = (await (await api(f, accessToken, `${API}/files?fields=id${owner ? "&supportsAllDrives=true" : ""}`, { method: "POST", headers: { "Content-Type": "application/json", ...keys }, body: JSON.stringify({ name: safeName, mimeType: GOOGLE_FOLDER_MIME, ...(owner ? { parents: [owner.parentId], appProperties: { [key]: owner.id } } : {}) }) })).json()) as { id: string };
  return made.id;
}

export function parseDriveFolder(input: string): { id: string; resourceKey: string | null } | null {
  const value = input.trim();
  const token = /^[a-zA-Z0-9_-]{1,200}$/;
  if (token.test(value)) return { id: value, resourceKey: null };
  try {
    const url = new URL(value);
    if (url.origin !== "https://drive.google.com" || url.username || url.password) return null;
    const id = /^(?:\/drive)?(?:\/u\/\d+)?\/folders\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    const resourceKey = url.searchParams.get("resourcekey");
    if (!id || !token.test(id) || (resourceKey !== null && !token.test(resourceKey))) return null;
    return { id, resourceKey };
  } catch {
    return null;
  }
}

export async function getWritableDriveFolder(accessToken: string, folder: { id: string; resourceKey: string | null }, f: FetchFn = fetch) {
  const response = await api(f, accessToken, `${API}/files/${encodeURIComponent(folder.id)}?supportsAllDrives=true&fields=name,mimeType,trashed,capabilities(canAddChildren)`, {
    headers: folder.resourceKey ? { "X-Goog-Drive-Resource-Keys": `${folder.id}/${folder.resourceKey}` } : {},
  });
  const data = await response.json() as { name?: string; mimeType?: string; trashed?: boolean; capabilities?: { canAddChildren?: boolean } };
  if (data.mimeType !== GOOGLE_FOLDER_MIME || data.trashed || !data.capabilities?.canAddChildren || !data.name) {
    throw new DriveError("Escolha uma pasta ativa em que a conta conectada possa adicionar arquivos.");
  }
  return data.name;
}

export async function uploadFile(accessToken: string, p: { name: string; mimeType: string; parentId: string; parentResourceKey?: string | null; buffer: Buffer; convertToDoc: boolean }, f: FetchFn = fetch): Promise<{ id: string; webViewLink: string; isGoogleDoc: boolean }> {
  if (p.buffer.length > MAX_DRIVE_BYTES) throw new DriveError("Arquivo grande demais para enviar ao Drive (máximo de 25 MB).");
  const boundary = `legalos-${Math.random().toString(36).slice(2)}`;
  const meta = { name: p.name, parents: [p.parentId], ...(p.convertToDoc ? { mimeType: GOOGLE_DOC_MIME } : {}) };
  const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${p.mimeType}\r\n\r\n`);
  const body = Buffer.concat([head, p.buffer, Buffer.from(`\r\n--${boundary}--`)]);
  const res = await api(f, accessToken, `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink,mimeType`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}`, ...(p.parentResourceKey ? { "X-Goog-Drive-Resource-Keys": `${p.parentId}/${p.parentResourceKey}` } : {}) }, body });
  const j = (await res.json()) as { id: string; webViewLink?: string; mimeType?: string };
  return { id: j.id, webViewLink: j.webViewLink ?? `https://drive.google.com/file/d/${j.id}/view`, isGoogleDoc: j.mimeType === GOOGLE_DOC_MIME };
}

/** Troca o conteúdo de um arquivo que já está no Drive (mesmo link). Documento Google não é sobrescrito (perderia a edição feita lá). */
export async function updateFileContent(accessToken: string, p: { fileId: string; mimeType: string; buffer: Buffer }, f: FetchFn = fetch): Promise<{ id: string; webViewLink: string }> {
  if (p.buffer.length > MAX_DRIVE_BYTES) throw new DriveError("Arquivo grande demais para enviar ao Drive.");
  const res = await api(f, accessToken, `${UPLOAD}/files/${encodeURIComponent(p.fileId)}?uploadType=media&supportsAllDrives=true&fields=id,webViewLink`, { method: "PATCH", headers: { "Content-Type": p.mimeType }, body: new Uint8Array(p.buffer) });
  const j = (await res.json()) as { id: string; webViewLink?: string };
  return { id: j.id, webViewLink: j.webViewLink ?? `https://drive.google.com/file/d/${j.id}/view` };
}

/** Manda para a lixeira um arquivo criado pelo LegalOS. Já não existir lá não é erro. */
export async function trashFile(accessToken: string, fileId: string, f: FetchFn = fetch): Promise<void> {
  try {
    await api(f, accessToken, `${API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
  } catch (e) {
    if (!(e instanceof DriveError && e.status === 404)) throw e;
  }
}

export type DriveChild = { id: string; name: string; mimeType: string; size?: string };

/** Filhos diretos de uma pasta que a conta conectada enxerga. */
export async function listChildren(accessToken: string, folderId: string, f: FetchFn = fetch): Promise<DriveChild[]> {
  const out: DriveChild[] = [];
  let page = "";
  do {
    const q = new URLSearchParams({ q: `'${escapeQ(folderId)}' in parents and trashed=false`, fields: "nextPageToken,files(id,name,mimeType,size)", pageSize: "1000", supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(page ? { pageToken: page } : {}) });
    const j = (await (await api(f, accessToken, `${API}/files?${q}`)).json()) as { files?: DriveChild[]; nextPageToken?: string };
    out.push(...(j.files ?? []));
    page = j.nextPageToken ?? "";
  } while (page);
  return out;
}

/** Baixa o conteúdo: Documento Google → exporta como .docx; outros arquivos → conteúdo original. */
export async function downloadFile(accessToken: string, fileId: string, isGoogleDoc: boolean, f: FetchFn = fetch): Promise<Buffer> {
  const url = isGoogleDoc ? `${API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(DOCX_MIME)}` : `${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  const res = await api(f, accessToken, url);
  const buf = Buffer.from(await res.arrayBuffer().catch(() => { throw new DriveError("O download do Drive foi interrompido. Tente de novo em instantes."); }));
  if (buf.length > MAX_DRIVE_BYTES) throw new DriveError("O arquivo no Drive é grande demais para trazer (máximo de 25 MB).");
  return buf;
}
