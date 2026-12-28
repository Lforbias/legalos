/** Link "abrir no WhatsApp" com a mensagem pronta (a pessoa revisa e envia). `null` se o telefone não servir. */
export function waLink(phone: string | null | undefined, text: string): string | null {
  let digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`; // número nacional sem o código do país
  return digits.length >= 12 && digits.length <= 15 ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null;
}
