import { AsyncLocalStorage } from "node:async_hooks";
import type { Tenant } from "@/server/session";

/**
 * Identidade de uma chamada autenticada sem cookie (MCP completo). Dentro de `machineTenant.run`, `requireTenant()` e
 * companhia devolvem a pessoa que conectou, com as mesmas permissões que ela tem no site. Só o servidor preenche.
 */
export const machineTenant = new AsyncLocalStorage<Tenant>();
