/** Avisa por e-mail quando a conta entra por um aparelho que nunca tinha sido usado. */
import { product } from "@/config/product";
import { formatDateTime } from "@/lib/dates/format";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { renderMail } from "@/lib/mail/layout";
import { sendMailSafe } from "@/lib/mail/mailer";

/** Sem os números de versão: atualizar o navegador não é aparelho novo. */
export const deviceKey = (userAgent: string) => userAgent.replace(/[\d._]+/g, "").slice(0, 200);

export async function warnIfNewDevice(userId: string, sessionId: string, userAgent: string | null | undefined, ip: string | null | undefined) {
  if (!userAgent) return false;
  try {
    const before = await db.session.findMany({ where: { userId, id: { not: sessionId } }, select: { userAgent: true }, orderBy: { createdAt: "desc" }, take: 200 });
    // primeiro acesso da conta não é novidade para ninguém
    if (!before.length || before.some((s) => s.userAgent && deviceKey(s.userAgent) === deviceKey(userAgent))) return false;
    const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } });
    const mail = renderMail({
      title: `Olá, ${user.name}`,
      paragraphs: [
        `Sua conta acabou de entrar por um aparelho que ainda não tinha sido usado, em ${formatDateTime(new Date())}${ip ? ` (IP ${ip})` : ""}.`,
        "Se foi você, não precisa fazer nada. Se não foi, troque a senha agora e encerre as sessões em Minha conta.",
      ],
    });
    await sendMailSafe({ to: user.email, subject: `Acesso em um aparelho novo — ${product.name}`, text: mail.text, html: mail.html });
    return true;
  } catch (e) {
    // o aviso nunca impede o acesso
    logger.warn("new_device.warn_failed", { error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
