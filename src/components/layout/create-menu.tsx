"use client";

import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import * as React from "react";
import { CalendarClock, CalendarPlus, CheckSquare, FileText, Handshake, Scale, Users, Wallet } from "lucide-react";
import { Menu, MenuItem } from "@/components/ui/menu";
import { newActivityOptionsAction } from "@/modules/agenda/actions";
import type { ActivityData } from "@/modules/agenda/new-activity-dialog";
import { safeAction } from "@/lib/safe-action";

// os formulários só são baixados quando a pessoa abre a janela
const ActivityDialog = dynamic(() => import("@/modules/agenda/new-activity-dialog").then((m) => m.ActivityDialog), { ssr: false });

export type CreatePermissions = {
  canCreateTask: boolean;
  canCreateDeadline: boolean;
  canCreateClient: boolean;
  canCreateCase: boolean;
  canCreateEntry: boolean;
  canCreateDocument: boolean;
  canCreateLead: boolean;
};

/** Botão "Criar" (topo no computador, barra de baixo no celular), na ordem de uso. */
export function CreateMenu({ trigger, panelClassName, canCreateTask, canCreateDeadline, canCreateClient, canCreateCase, canCreateEntry, canCreateDocument, canCreateLead }: CreatePermissions & { trigger: React.ReactNode; panelClassName?: string }) {
  const router = useRouter();
  const [, startTransition] = React.useTransition();
  const [activity, setActivity] = React.useState<ActivityData | null>(null);
  // falha de rede: o aviso fica no próprio menu e a tela de baixo (com o que foi digitado) continua
  const [error, setError] = React.useState<string | null>(null);
  const offline = "Sem conexão: não foi possível concluir. Verifique a internet e tente de novo.";
  const openActivity = (close: () => void) =>
    startTransition(async () => {
      setError(null);
      const res = await safeAction(() => newActivityOptionsAction(), offline);
      if (res.offline) return setError(offline);
      close();
      if (res.ok && res.data?.types.length) setActivity(res.data);
      else router.push("/agenda/novo");
    });
  const items = [
    { on: canCreateDeadline, label: "Novo prazo", icon: CalendarClock, href: "/prazos/novo" },
    { on: canCreateClient, label: "Novo cliente", icon: Users, href: "/clientes/novo" },
    { on: canCreateCase, label: "Novo caso ou processo", icon: Scale, href: "/processos/novo" },
    { on: canCreateEntry, label: "Novo lançamento", icon: Wallet, href: "/financeiro/lancamentos/novo" },
    { on: canCreateDocument, label: "Novo documento", icon: FileText, href: "/documentos?enviar=1" },
    { on: canCreateLead, label: "Nova oportunidade", icon: Handshake, href: "/crm/novo" },
  ];
  return (
    <>
      <Menu label="Criação rápida" trigger={trigger} panelClassName={panelClassName}>
        {(close) => (
          <>
            {/* só aparece o que a pessoa pode criar */}
            {canCreateTask ? (
              <>
                <MenuItem onClick={() => openActivity(close)}>
                  <CheckSquare className="h-4 w-4" aria-hidden /> Nova atividade
                </MenuItem>
                <MenuItem onClick={() => { close(); router.push("/agenda/novo?tipo=evento"); }}>
                  <CalendarPlus className="h-4 w-4" aria-hidden /> Marcar reunião
                </MenuItem>
              </>
            ) : null}
            {items.filter((i) => i.on).map((i) => (
              <MenuItem key={i.href} onClick={() => { close(); router.push(i.href); }}>
                <i.icon className="h-4 w-4" aria-hidden /> {i.label}
              </MenuItem>
            ))}
            {!canCreateClient || !canCreateCase ? <p className="max-w-64 px-2.5 py-1 text-xs text-muted">Cliente e processo: peça a um advogado.</p> : null}
            {error ? <p role="alert" className="max-w-64 px-2.5 py-1 text-xs text-danger">{error}</p> : null}
          </>
        )}
      </Menu>
      {activity ? <ActivityDialog {...activity} onClosed={() => setActivity(null)} /> : null}
    </>
  );
}
