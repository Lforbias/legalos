/**
 * Andamento traduzido: transforma o título técnico de uma movimentação do tribunal (TPU/CNJ, PJe, eproc) em português
 * simples e sugere o próximo passo do escritório. Só regras (sem IA): é um apoio de leitura, não substitui ler o ato.
 */

export type MovementLevel = "acao" | "atencao" | "info";
export type MovementExplanation = { plain: string; next: string | null; level: MovementLevel; client: string; tellClient: boolean };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

type Rule = { test: RegExp; plain: string; next: string | null; level: MovementLevel; client?: string; tell?: true };

// Ordem importa: o primeiro que casar vence (do mais específico para o mais genérico).
const RULES: Rule[] = [
  { test: /^(autos )?(concluso|conclusao)/, plain: "O processo foi para o juiz decidir.", next: null, level: "info", client: "o processo está com o juiz para decisão" },
  { test: /transit(o|ado) em julgado/, plain: "A decisão ficou definitiva: não cabe mais recurso.", next: "Avalie o cumprimento de sentença (ou o arquivamento) e avise o cliente.", level: "acao", client: "a decisão do seu processo ficou definitiva", tell: true },
  { test: /acordao|julgamento.*(recurso|apelacao|agravo)|(provido|desprovido|nao conhecido|negado provimento|dado provimento)/, plain: "O tribunal julgou o recurso.", next: "Leia o acórdão e avalie embargos de declaração (5 dias úteis) ou recurso às instâncias superiores (15 dias úteis; 8 no trabalho).", level: "acao", client: "o tribunal julgou o recurso do seu processo", tell: true },
  { test: /sentenca|julgad[oa] (procedente|improcedente|parcialmente)|(procedente|improcedente) o pedido|extin(to|cao) (o processo|com|sem) /, plain: "Saiu a sentença.", next: "Leia a sentença e avalie recurso (15 dias úteis; 8 no trabalho; 10 no Juizado) e embargos de declaração (5 dias úteis).", level: "acao", client: "saiu a sentença do seu processo", tell: true },
  { test: /homologad[oa]? (o |a )?acordo|homologacao de acordo/, plain: "O juiz aprovou o acordo entre as partes.", next: "Confira valores, datas de pagamento e avise o cliente.", level: "acao", client: "o juiz homologou o acordo", tell: true },
  { test: /(tutela|liminar).*(concedid|deferid)|(concedid|deferid).*(tutela|liminar)/, plain: "O juiz concedeu o pedido urgente (liminar/tutela).", next: "Avise o cliente e acompanhe o cumprimento pela outra parte.", level: "acao", client: "o juiz concedeu o pedido urgente", tell: true },
  { test: /(tutela|liminar).*(indeferid|negad)|(indeferid|negad).*(tutela|liminar)/, plain: "O juiz negou o pedido urgente (liminar/tutela).", next: "Avalie agravo de instrumento (15 dias úteis) ou novo pedido.", level: "acao", client: "o juiz negou o pedido urgente", tell: true },
  { test: /audiencia.*(designad|marcad|redesignad|agendad)|(designad|redesignad).*audiencia/, plain: "Foi marcada (ou remarcada) uma audiência.", next: "Coloque na agenda, avise o cliente e as testemunhas.", level: "acao", client: "foi marcada uma audiência no seu processo", tell: true },
  { test: /audiencia.*(realizad|ocorrid)|termo de audiencia/, plain: "A audiência aconteceu.", next: "Confira a ata: pode haver prazo aberto ou acordo.", level: "atencao", client: "a audiência do seu processo foi realizada", tell: true },
  { test: /audiencia.*(cancelad|nao realizad)/, plain: "A audiência foi cancelada.", next: "Atualize a agenda e avise o cliente.", level: "atencao", client: "a audiência foi cancelada", tell: true },
  { test: /(bloqueio|penhora|sisbajud|bacenjud|renajud|arresto)/, plain: "Houve bloqueio ou penhora de bens/valores.", next: "Confira o valor e se cabe impugnação ou pedido de liberação.", level: "acao", client: "houve bloqueio/penhora no processo", tell: true },
  { test: /alvara|levantamento|transferencia de valores|liberacao de valores/, plain: "Dinheiro liberado (alvará/levantamento).", next: "Acompanhe o saque/transferência e faça o repasse ao cliente.", level: "acao", client: "foi liberado um valor no seu processo", tell: true },
  { test: /laudo|pericia|perito/, plain: "Novidade na perícia (nomeação, laudo ou honorários do perito).", next: "Se o laudo foi juntado, há prazo para manifestação (15 dias úteis).", level: "atencao", client: "houve andamento na perícia", tell: true },
  { test: /calculo|contadoria|liquidacao/, plain: "Andamento sobre cálculos/liquidação de valores.", next: "Confira os cálculos: pode haver prazo para impugnar.", level: "atencao", client: "houve andamento nos cálculos" },
  { test: /decorrid[oa] (o )?prazo|prazo decorrido|decurso de prazo/, plain: "Terminou o prazo de alguém (sem ou com manifestação).", next: "Confira se era prazo do escritório e se foi cumprido.", level: "atencao", client: "terminou um prazo no processo" },
  { test: /(expedi[cd]|emitid|certificad).*(intimacao|notificacao)|intimacao.*(expedid|eletronica)|(intimad|notificad)[oa]/, plain: "O tribunal emitiu uma intimação.", next: "Veja na Central Judicial: o prazo corre da ciência (no sistema, até 10 dias depois do envio).", level: "acao", client: "o tribunal emitiu uma intimação no seu processo" },
  { test: /citacao|citad[oa]|mandado de citacao|carta de citacao/, plain: "Andamento da citação (chamar o réu ao processo).", next: "Se o escritório defende o réu, a contestação tem prazo; se é o autor, acompanhe se a citação deu certo.", level: "atencao", client: "houve andamento na citação" },
  { test: /mandado.*(cumprid|devolvid|negativ|positiv)|(ar|aviso de recebimento).*(positivo|negativo|juntad)/, plain: "O oficial/correio devolveu o resultado da diligência.", next: "Se deu negativo, providencie novo endereço.", level: "atencao", client: "voltou o resultado de uma diligência" },
  { test: /decisao|interlocutori/, plain: "O juiz tomou uma decisão no meio do processo.", next: "Leia a decisão: pode exigir providência ou caber agravo (15 dias úteis).", level: "acao", client: "o juiz tomou uma decisão no processo" },
  { test: /despacho|mero expediente|proferido despacho/, plain: "O juiz deu uma ordem de andamento.", next: "Leia o despacho: pode haver determinação para o escritório.", level: "atencao", client: "o juiz deu andamento ao processo" },
  { test: /juntada de (peticao|manifestacao|contestacao|replica|documento|recurso|contrarrazoes)|peticao (juntada|protocolada|incidental)|(juntad|protocolad)[oa]/, plain: "Foi anexada uma petição ou documento ao processo.", next: "Veja quem peticionou: se foi a outra parte, pode caber resposta.", level: "atencao", client: "foi juntado um documento ao processo" },
  { test: /remessa|remetid|enviad[oa]s? (os autos|ao|a )|redistribu/, plain: "O processo foi enviado para outro setor ou tribunal.", next: null, level: "info", client: "o processo foi encaminhado para outro setor" },
  { test: /recebid[oa]s? (os autos|o recurso)|recebimento/, plain: "O processo (ou recurso) chegou ao destino.", next: null, level: "info", client: "o processo chegou ao novo setor" },
  { test: /distribuid|distribuicao/, plain: "O processo (ou recurso) foi distribuído a um juiz/relator.", next: null, level: "info", client: "o processo foi distribuído" },
  { test: /suspens|sobrestad/, plain: "O processo ficou suspenso.", next: "Anote a causa e a data para retomar o acompanhamento.", level: "atencao", client: "o processo foi suspenso", tell: true },
  { test: /arquivad|arquivamento|baixa definitiva/, plain: "O processo foi arquivado.", next: "Confirme se tudo foi cumprido e encerre o caso no LegalOS.", level: "atencao", client: "o processo foi arquivado", tell: true },
  { test: /desarquivad/, plain: "O processo saiu do arquivo.", next: "Veja o motivo do desarquivamento.", level: "atencao", client: "o processo foi desarquivado" },
  { test: /publicad|disponibilizad|diario/, plain: "Um ato foi publicado no Diário.", next: "Veja na Central Judicial se abriu prazo.", level: "atencao", client: "saiu uma publicação no processo" },
  { test: /ciencia|confirmad[oa] a intimacao|leitura/, plain: "Alguém tomou ciência de uma intimação.", next: null, level: "info", client: "houve ciência de uma intimação" },
  { test: /custas|guia|preparo|deposito recursal/, plain: "Andamento sobre custas, guias ou depósito.", next: "Confira se há guia a pagar e o vencimento.", level: "atencao", client: "houve andamento sobre custas" },
];

export function explainMovement(title: string, description?: string | null): MovementExplanation | null {
  const t = norm(`${title} ${description ?? ""}`).slice(0, 2000);
  if (!t) return null;
  const r = RULES.find((x) => x.test.test(norm(title))) ?? RULES.find((x) => x.test.test(t));
  if (!r) return null;
  return { plain: r.plain, next: r.next, level: r.level, client: r.client ?? r.plain.toLowerCase(), tellClient: r.tell === true };
}
