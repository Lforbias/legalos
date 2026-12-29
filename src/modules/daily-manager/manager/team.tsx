import { AccessDenied } from "@/components/layout/access-denied";
import { can, type TenantContext } from "@/server/context";
import { teamBoard } from "@/server/services/manager-team.service";
import { TeamBoard } from "./team-board";

export async function TeamTab({ ctx }: { ctx: TenantContext }) {
  if (!can(ctx, "whatsapp:manage") || !can(ctx, "tasks:read")) return <AccessDenied />;
  const { people, members } = await teamBoard(ctx);
  return <TeamBoard people={people} members={members} userId={ctx.userId} />;
}
