import { redirect } from "next/navigation";

/** A lista de tarefas virou a Agenda única (tarefas, prazos, audiências e eventos). Links antigos continuam funcionando. */
export default function TasksPage() {
  redirect("/agenda?visao=lista&tipos=TASK&periodo=todos");
}
