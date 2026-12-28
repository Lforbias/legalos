import { z } from "zod";
import ptBR from "zod/v4/locales/pt-BR.js";

// Mensagens padrão do validador em português (vale para o sistema todo; mensagens próprias dos campos continuam valendo).
z.config(ptBR());
