import { isOtpMigrationUri, otpMigrationToOtpauth } from "@/lib/pje/otp-migration";

/** Decode an authenticator QR locally in the browser; only its otpauth value is submitted. */
export async function readCourtOtpQr(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Seu navegador não conseguiu abrir a imagem.");
    context.drawImage(bitmap, 0, 0, width, height);
    const { default: jsQR } = await import("jsqr");
    const decoded = jsQR(context.getImageData(0, 0, width, height).data, width, height, { inversionAttempts: "attemptBoth" });
    if (!decoded) throw new Error("Não consegui ler o QR Code. Tente um print mais nítido ou cole a chave em texto.");
    // QR de "Transferir contas" do Google Authenticator: extrai a conta do tribunal aqui mesmo, no navegador.
    if (isOtpMigrationUri(decoded.data)) return otpMigrationToOtpauth(decoded.data);
    if (!decoded.data.startsWith("otpauth://")) throw new Error("Esse QR Code não é de um autenticador (2º fator).");
    return decoded.data;
  } finally {
    bitmap.close();
  }
}
