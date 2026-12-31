/** Barra cadastro de e-mail bloqueado pelo dono da plataforma ou de serviço de e-mail descartável. */
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";

// os mais usados; o que faltar o dono bloqueia pela tela
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net", "temp-mail.org",
  "tempmail.com", "tempmail.net", "tempmailo.com", "yopmail.com", "trashmail.com", "getnada.com", "nada.email", "dispostable.com",
  "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mintemail.com", "mohmal.com", "emailondeck.com", "moakt.com", "mailnesia.com",
]);

export async function assertEmailAllowed(email: string) {
  const value = email.trim().toLowerCase();
  const domain = value.slice(value.lastIndexOf("@") + 1);
  const message = DISPOSABLE.has(domain)
    ? "Use um e-mail fixo. Endereços temporários não são aceitos."
    : (await db.blockedEmail.count({ where: { value: { in: [value, domain] } } }))
      ? "Não é possível criar conta com este e-mail. Fale com o suporte."
      : null;
  if (message) throw new ValidationError(message, { email: [message] });
}
