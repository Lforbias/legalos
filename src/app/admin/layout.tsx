import { ArrowLeft } from "lucide-react";
import { Source_Serif_4 } from "next/font/google";
import Link from "next/link";
import { Brand } from "@/components/layout/brand";
import { AdminSearchBox } from "@/modules/platform/ops-controls";
import { AdminCrumb, AdminNav } from "@/modules/platform/nav";
import { requirePlatform } from "@/server/platform";
import "./admin.css";

// Baixada no build e servida pelo próprio app, como a fonte principal.
const serif = Source_Serif_4({ subsets: ["latin"], variable: "--font-admin-serif", display: "swap" });

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePlatform();
  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("");
  return (
    <div className={`admin-theme ${serif.variable} min-h-screen lg:flex`}>
      <aside className="flex flex-col gap-4 border-b border-border bg-surface px-3 py-4 lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:shrink-0 lg:border-b-0 lg:border-r">
        <div className="px-3">
          <Brand />
        </div>
        <div className="min-h-0 lg:flex-1 lg:overflow-y-auto">
          <AdminNav />
        </div>
        <div className="hidden items-center gap-2.5 border-t border-border px-2 pt-3 lg:flex">
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-bg text-xs font-semibold text-success">{initials}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{user.name}</p>
            <p className="truncate text-xs text-muted" title={user.email}>{user.email}</p>
          </div>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 lg:px-8">
          <AdminCrumb />
          <AdminSearchBox />
          <Link href="/dashboard" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm hover:bg-surface-2">
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Voltar ao sistema
          </Link>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
