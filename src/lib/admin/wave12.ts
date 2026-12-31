export const ADMIN_ROLES = { dono: "Dono", suporte: "Suporte", financeiro: "Financeiro", leitura: "Só leitura" } as const;
export type AdminRole = keyof typeof ADMIN_ROLES;
export type Area = "dinheiro" | "contas";

/** Dono faz tudo; suporte cuida de contas; financeiro cuida de dinheiro; leitura não muda nada. */
export const roleAllows = (role: string, area: Area) => role === "dono" || (role === "suporte" && area === "contas") || (role === "financeiro" && area === "dinheiro");

export const TOUR_STEPS = [
  { title: "Clientes", text: "Comece cadastrando quem você atende. Tudo o mais se liga ao cliente.", href: "/clientes" },
  { title: "Processos", text: "Cada processo ou caso reúne prazos, documentos e atividades.", href: "/processos" },
  { title: "Agenda", text: "Prazos, audiências e tarefas em um só lugar.", href: "/agenda" },
  { title: "Atendimento", text: "Conecte o WhatsApp quando quiser conversar com clientes por aqui.", href: "/atendimento" },
] as const;

export const NUDGES = [
  { step: "cliente", afterDays: 1, need: "client" as const, subject: "Cadastre o primeiro cliente", text: "Seu escritório já está pronto no LegalOS. O primeiro passo é cadastrar um cliente.", path: "/clientes/novo" },
  { step: "processo", afterDays: 3, need: "case" as const, subject: "Crie o primeiro processo", text: "Com o processo criado, prazos e documentos ficam no mesmo lugar.", path: "/processos/novo" },
  { step: "equipe", afterDays: 6, need: "team" as const, subject: "Convide sua equipe", text: "Trabalhe junto: convide quem atende com você.", path: "/configuracoes/equipe" },
] as const;
