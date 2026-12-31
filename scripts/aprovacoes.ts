/**
 * Fila de aprovação pelo terminal. Aprovar é só pela tela /admin/aprovacoes.
 *   npm run aprovacoes -- propor "<título>" "<área>" "<o que vai ser feito>"
 *   npm run aprovacoes -- aprovadas
 *   npm run aprovacoes -- concluir <id> "<o que foi feito>"
 */
import "./load-env";
import { completeProposal, createProposal, listApprovedProposals, listChangeRequests } from "../src/server/services/approvals.service";

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === "propor" && a && b && c) {
    const p = await createProposal({ title: a, area: b, summary: c });
    console.log(`Proposta criada: ${p.id}`);
    if (p.emailDelivered === false) console.warn("Atenção: o aviso por e-mail NÃO foi entregue.");
  } else if (cmd === "aprovadas") {
    const list = await listApprovedProposals();
    console.log(list.length ? list.map((p) => `${p.id} | ${p.area} | ${p.title}${p.adminNote ? ` | obs: ${p.adminNote}` : ""}`).join("\n") : "Nenhuma proposta aprovada na fila.");
    for (const p of await listChangeRequests()) console.log(`AJUSTE PEDIDO | ${p.id} | ${p.title} | ${p.changeRequest}`);
  } else if (cmd === "concluir" && a && b) {
    await completeProposal(a, b);
    console.log("Concluída.");
  } else {
    console.error('Uso: propor "<título>" "<área>" "<resumo>" | aprovadas | concluir <id> "<resultado>"');
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => (await import("../src/lib/db/client")).db.$disconnect());
