import { redirect } from "next/navigation";
import { tasksHref } from "@/lib/agenda-links";
import { todayYmd } from "@/lib/dates/ymd";
import { requireTenant } from "@/server/session";

/** A lista de tarefas virou a Agenda única (tarefas, prazos, audiências e eventos). Links antigos continuam funcionando. */
export default async function TasksPage({ searchParams }: { searchParams: Promise<{ responsavel?: string; atrasadas?: string }> }) {
  const { ctx } = await requireTenant();
  redirect(tasksHref(await searchParams, todayYmd(ctx.timezone)));
}
