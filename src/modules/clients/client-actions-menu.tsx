"use client";

import Link from "next/link";
import { MoreHorizontal } from "lucide-react";
import * as React from "react";
import { Menu, MenuItem } from "@/components/ui/menu";
import { FullTimelineButton } from "@/modules/cases/full-timeline-drawer";
import { ArchiveClientButton } from "./client-actions";
import { DossierButton } from "./dossier-drawer";

const ITEM = "block rounded-lg px-3 py-2 text-sm transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none";

/** "Ações" da ficha do cliente. As janelas ficam fora do menu, que some ao escolher um item. */
export function ClientActionsMenu({ clientId, clientName, links, dossier, canDelete }: {
  clientId: string;
  clientName: string;
  links: { href: string; label: string; prefetch?: boolean }[];
  dossier: boolean;
  canDelete: boolean;
}) {
  const timeline = React.useRef<() => void>(null);
  const dossierRef = React.useRef<() => void>(null);
  const archive = React.useRef<() => void>(null);
  return (
    <>
      <Menu label="Mais ações do cliente" trigger={<span className="flex h-10 items-center gap-2 px-3 text-sm"><MoreHorizontal className="h-4 w-4" aria-hidden /> Ações</span>}>
        {(close) => (
          <>
            {links.map((l) => <Link key={l.href} href={l.href} prefetch={l.prefetch} role="menuitem" onClick={close} className={ITEM}>{l.label}</Link>)}
            <MenuItem onClick={() => { close(); timeline.current?.(); }}>Linha completa</MenuItem>
            {dossier ? <MenuItem onClick={() => { close(); dossierRef.current?.(); }}>Dossiê</MenuItem> : null}
            {canDelete ? <MenuItem className="text-danger" onClick={() => { close(); archive.current?.(); }}>Excluir cliente</MenuItem> : null}
          </>
        )}
      </Menu>
      <FullTimelineButton clientId={clientId} openRef={timeline} />
      {dossier ? <DossierButton clientId={clientId} openRef={dossierRef} /> : null}
      {canDelete ? <ArchiveClientButton clientId={clientId} clientName={clientName} openRef={archive} /> : null}
    </>
  );
}
