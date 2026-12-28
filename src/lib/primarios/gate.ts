import { can, type TenantContext } from "@/server/context";

/**
 * O Primários usa a chave MCP de UM escritório: só esse escritório, e só quem o administra, pode abrir.
 * Sem as três variáveis (escritório, segredo forte e endereço) ele não existe para ninguém.
 */
export function primariosAccess(tenant: { ctx: TenantContext } | null, env: Record<string, string | undefined> = process.env) {
  const org = env.PRIMARIOS_ORG_ID, secret = env.PRIMARIOS_SEGREDO ?? "";
  if (!tenant || !org || secret.length < 32 || tenant.ctx.organizationId !== org || !can(tenant.ctx, "organization:manage")) return null;
  return { secret, url: env.PRIMARIOS_URL || "http://primarios:3200" };
}

/** A página do Primários tem scripts embutidos: recebem o nonce desta requisição, sem afrouxar a CSP do LegalOS. */
export const primariosRewrite = (html: string, nonce: string) => html.replaceAll("<script>", `<script nonce="${nonce.replace(/[^A-Za-z0-9+/=_-]/g, "")}">`);
