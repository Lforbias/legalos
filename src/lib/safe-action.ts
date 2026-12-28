import { unstable_rethrow } from "next/navigation";
import type { ActionState } from "@/lib/validation/common";

export const OFFLINE_MESSAGE = "Falha de conexão: não foi possível confirmar se foi salvo. O que você digitou continua na tela. Verifique a internet e tente de novo.";

/**
 * Chama uma Server Action sem deixar a queda de rede chegar à tela de erro (que apaga o que foi digitado).
 * `offline: true` avisa quem chamou para NÃO atualizar a tela: router.refresh() sem rede recarrega a página inteira.
 */
export async function safeAction<T = undefined>(fn: () => Promise<ActionState<T>>, message = OFFLINE_MESSAGE): Promise<ActionState<T> & { offline?: boolean }> {
  try {
    return await fn();
  } catch (e) {
    unstable_rethrow(e); // redirect() e notFound() seguem o caminho normal
    return { ok: false, message, offline: true };
  }
}
