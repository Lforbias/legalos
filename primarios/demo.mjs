// Dados inventados para o modo demonstração. Mesmo formato das ferramentas do LegalOS.
const d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const nomes = ["Marina Alves Duarte", "Roberto Teixeira", "Sandra Prado", "Helena Costa", "Paulo Mendes", "Lúcia Nogueira", "Eduardo Lima", "Antônio Ferraz"];
const areas = ["Trabalhista", "Trabalhista", "Trabalhista", "Cível", "Previdenciário", "Previdenciário", "Trabalhista", "Imobiliário"];
const clientes = nomes.map((nome, i) => ({ id: `c${i}`, nome, tipo: "PERSON", situacao: "ACTIVE", cidade: "São Paulo", estado: "SP", etiquetas: [] }));
const processos = [...nomes, nomes[0], nomes[3]].map((nome, i) => ({ id: `p${i}`, clientId: `c${i % 8 === i ? i : i === 8 ? 0 : 3}`, numero: `000${1800 + i}-55.2026.5.02.00${10 + i}`, titulo: `${nome} · ${areas[i % 8]}`, area: areas[i % 8], situacao: "ACTIVE", fase: i % 3 ? "Conhecimento" : "Recursal", atualizado_em: d(-i * 7) }));
const prazos = [{ titulo: "Contestação", vencimento: d(0), processo: processos[1].titulo }, { titulo: "Recurso ordinário", vencimento: d(1), processo: processos[2].titulo }, { titulo: "Manifestação sobre laudo", vencimento: d(3), processo: processos[3].titulo }];

export function demoTool(name, a = {}) {
  const q = String(a.q ?? "").toLowerCase();
  if (name === "hoje") return { hoje: d(0), prazos_proximos_7_dias: prazos, tarefas_atrasadas_minhas: [{ id: "t1", titulo: "Cobrar holerites da cliente", vencimento: d(-2), processo: processos[0].titulo }], intimacoes_novas: 2 };
  if (name === "buscar_clientes") return clientes.filter((c) => c.nome.toLowerCase().includes(q));
  if (name === "buscar_processos") return processos.filter((p) => (p.titulo + p.numero).toLowerCase().includes(q) && (!a.clientId || p.clientId === a.clientId));
  if (name === "ver_cliente") { const c = clientes.find((x) => x.id === a.id); if (!c) throw new Error("cliente não encontrado"); return { cliente: { ...c, name: c.nome }, processos: processos.filter((p) => p.clientId === c.id), documentos_do_cliente: [{ nome: "Procuração.pdf" }, { nome: "Contrato de honorários.docx" }] }; }
  if (name === "ver_processo") { const p = processos.find((x) => x.id === a.id); if (!p) throw new Error("processo não encontrado"); return { processo: p, partes: [{ papel: "Autor", nome: clientes.find((c) => c.id === p.clientId).nome, nosso_cliente: true }], ultimos_andamentos: [{ titulo: "Audiência designada", data: d(-3) }, { titulo: "Petição inicial distribuída", data: d(-40) }], prazos_abertos: prazos.filter((z) => z.processo === p.titulo), tarefas_abertas: [], documentos: [{ nome: "Petição inicial.docx" }] }; }
  throw new Error("sem dados de demonstração para esta consulta");
}

export function demoResposta() {
  return { fala: "Este é o modo demonstração. Há três prazos nesta semana, um deles vence hoje.", blocos: [
    { t: "sum", html: "<b>Modo demonstração</b>, com dados inventados. Há <b>3 prazos</b> nos próximos 7 dias." },
    { t: "alerts", ttl: "Prazos", items: prazos.map((p, i) => [i ? "warn" : "bad", p.vencimento.slice(8) + "/" + p.vencimento.slice(5, 7), p.titulo, p.processo, ""]) },
    { t: "src", items: [["lm", "Demonstração"]] },
  ] };
}
