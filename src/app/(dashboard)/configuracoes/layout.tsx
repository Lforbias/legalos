import { SettingsHeader } from "@/components/layout/settings-header";
import { SettingsNav } from "@/components/layout/settings-nav";
import { SETTINGS_ITEMS } from "@/config/settings";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { ctx } = await requireTenant();
  const items = SETTINGS_ITEMS.filter(i => !i.permission || can(ctx, i.permission));
  return <div className="mx-auto max-w-5xl"><SettingsNav items={items} /><SettingsHeader items={items} />{children}</div>;
}
