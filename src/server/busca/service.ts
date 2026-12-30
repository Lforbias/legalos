import "server-only";
import { z } from "zod";
import type { DjenHttp, DjenItem } from "@/lib/djen/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { formatCnj, onlyDigits } from "@/lib/validation/br-documents";
import { digitosCnj, lerOab } from "@/lib/busca/links";
import { temaPorSlug, TRIBUNAIS_DECISOES } from "@/lib/busca/temas";
import { emSegredo, resultadoDecisao, textoLimpo, trechoDe } from "@/lib/busca/texto";
import { LIMITES, type ConsultaDecisoes, type ConsultaOab, type ConsultaProcesso, type EstadoBusca, type Falha, type Janela, type PedidoRemocao, type ProcessoDaOab, type Publicacao, type Remocao, type Resultado, type ResultadoDecisao, type StatusRemocao, type TipoRemocao, type Visitante } from "@/lib/busca/types";
import { event, sql, uid } from "@/server/audience/store";
import { comCache, falha, FalhaConsulta, indisponivel, lerDjen, limiteDoVisitante, remocoesPorIp } from "./fonte";

/**
 * LegalOS Busca: consulta pública. Só DJEN (nunca DataJud), só tabelas audience_* (nunca dados de escritórios).
 * Regras completas em docs/legalos-busca/contrato.md.
 */

export type OpcoesConsulta = { http?: DjenHttp; agora?: Date };

export async function estadoBusca(): Promise<EstadoBusca> {
  const r = (
    await sql<{ busca_enabled: boolean; legal_approved: boolean; pausa: Date | null }>(
      "SELECT busca_enabled,legal_approved,(SELECT expires_at FROM audience_busca_cache WHERE key='pausa' AND expires_at>now()) pausa FROM audience_settings WHERE id=1",
    )
  )[0];
  return {
    ativa: Boolean(r?.busca_enabled && r.legal_approved),
    ligadaNoAdmin: Boolean(r?.busca_enabled),
    termosAprovados: Boolean(r?.legal_approved),
    pausadaAte: r?.pausa ? r.pausa.toISOString() : null,
  };
}

/** Para menus e layout: em qualquer erro, considera desligada. */
export async function buscaAtiva(): Promise<boolean> {
  try {
    return (await estadoBusca()).ativa;
  } catch {
    return false;
  }
}

/** O que vai para o cache: já limpo, sem itens cancelados. O corte por conta e por remoção acontece na leitura. */
type Item = {
  id: string;
  data: string | null;
  tribunal: string | null;
  orgao: string | null;
  classe: string | null;
  tipo: string;
  link: string | null;
  processo: string | null; // 20 dígitos com verificador válido
  texto: string | null; // null: sem texto ou segredo de justiça
};
type Guardado = { janela: Janela; itens: Item[] };

/** A fonte manda rótulos em maiúsculas com as letras acentuadas em minúsculas ("SENTENçA"): sobe o que sobrou. */
const caixa = (v: string | null) => (v && v.replace(/[à-ÿ]/g, "") === v.replace(/[à-ÿ]/g, "").toLocaleUpperCase("pt-BR") ? v.toLocaleUpperCase("pt-BR") : v);

function guardar(it: DjenItem): Item {
  const texto = textoLimpo(it.texto);
  return {
    id: it.id,
    data: it.disponibilizadoEm,
    tribunal: it.tribunal,
    orgao: caixa(it.orgao),
    classe: caixa(it.classe),
    tipo: it.tipoDocumento ?? it.tipoComunicacao ?? "Publicação",
    link: it.link && /^https?:\/\//i.test(it.link) ? it.link : null,
    processo: it.numeroProcesso ? digitosCnj(it.numeroProcesso) : null,
    texto: !texto || emSegredo(texto) ? null : texto,
  };
}

const maisRecentes = (a: Item, b: Item) => (b.data ?? "").localeCompare(a.data ?? "");
const guardarTodos = (itens: DjenItem[]) => itens.filter((it) => !it.cancelada).map(guardar).sort(maisRecentes);
const publicacao = (i: Item, comConta: boolean): Publicacao => ({ id: i.id, data: i.data, tribunal: i.tribunal, orgao: i.orgao, classe: i.classe, tipo: i.tipo, link: i.link, temTeor: i.texto !== null, teor: comConta ? i.texto : null });

function janela(dias: number, agora: Date, parcial: boolean): Janela {
  const ate = todayYmd("America/Sao_Paulo", agora);
  return { desde: addDays(ate, -dias), ate, consultadoEm: agora.toISOString(), parcial };
}
const periodo = (dias: number, agora: Date) => {
  const j = janela(dias, agora, false);
  return { inicio: j.desde, fim: j.ate };
};

/** Pedidos de remoção em vigor entre os alvos informados, no formato "tipo:alvo". */
async function suprimidos(alvos: (string | null)[]): Promise<Set<string>> {
  const lista = [...new Set(alvos.filter((a): a is string => Boolean(a)))];
  if (!lista.length) return new Set();
  const r = await sql<{ kind: TipoRemocao; target: string }>("SELECT kind,target FROM audience_busca_removals WHERE (status='mantida' OR (status='pendente' AND hides)) AND target=ANY($1::text[])", lista);
  return new Set(r.map((x) => `${x.kind}:${x.target}`));
}

async function semSuprimidos<T extends Item>(itens: T[]): Promise<T[]> {
  const fora = await suprimidos(itens.flatMap((i) => [i.id, i.processo]));
  return itens.filter((i) => !fora.has(`publicacao:${i.id}`) && !(i.processo && fora.has(`processo:${i.processo}`)));
}

const REMOVIDO = () => falha("REMOVIDO", "Este item foi ocultado a pedido, pelo canal de remoção.");

/** Ordem comum: área ligada, limite do visitante, consulta, contagem do funil (sem registrar o que foi consultado). */
async function consultar<T>(visitante: Visitante, agora: Date, rodar: () => Promise<Resultado<T>>): Promise<Resultado<T>> {
  if (!(await buscaAtiva())) return falha("DESLIGADA", "A consulta pública não está disponível.");
  const limite = limiteDoVisitante(visitante.ip, agora);
  if (limite) return limite;
  try {
    const r = await rodar();
    if (r.ok) await event("busca", "busca").catch(() => {});
    return r;
  } catch (e) {
    if (e instanceof FalhaConsulta) return e.falha;
    throw e;
  }
}

const invalida = (mensagem: string): Falha => falha("ENTRADA_INVALIDA", mensagem);

/** Publicações de um processo (aceita o número com ou sem pontuação). */
export async function consultarProcesso(numero: string, visitante: Visitante, opts: OpcoesConsulta = {}): Promise<Resultado<ConsultaProcesso>> {
  const digitos = digitosCnj(numero);
  if (!digitos) return invalida("Número de processo inválido. Confira os 20 dígitos.");
  const agora = opts.agora ?? new Date();
  return consultar<ConsultaProcesso>(visitante, agora, async () => {
    if ((await suprimidos([digitos])).has(`processo:${digitos}`)) return REMOVIDO();
    const g = await comCache<Guardado>(`processo:${digitos}`, LIMITES.cacheMin, agora, async () => {
      const r = await lerDjen({ numeroProcesso: digitos, ...periodo(LIMITES.diasProcesso, agora) }, LIMITES.paginasProcesso, agora, opts.http);
      const certos = r.itens.filter((it) => it.numeroProcesso === digitos);
      // a fonte ignora parâmetro que não conhece e devolve o dia inteiro: nunca mostrar publicação de outro processo
      if (r.itens.length && !certos.length) throw indisponivel();
      return { janela: janela(LIMITES.diasProcesso, agora, r.parcial || certos.length < r.itens.length), itens: guardarTodos(certos) };
    });
    const itens = await semSuprimidos(g.itens);
    return {
      ok: true,
      dados: { ...g.janela, numero: formatCnj(digitos), digitos, tribunal: itens.find((i) => i.tribunal)?.tribunal ?? null, publicacoes: itens.map((i) => publicacao(i, visitante.comConta)) },
    };
  });
}

/** Processos com publicação recente para uma OAB. Sem partes e sem teor. */
export async function consultarOab(entrada: { uf: string; numero: string }, visitante: Visitante, opts: OpcoesConsulta = {}): Promise<Resultado<ConsultaOab>> {
  const o = lerOab(entrada.uf, entrada.numero);
  if (!o) return invalida("Informe a UF e o número da OAB (somente números).");
  const agora = opts.agora ?? new Date();
  return consultar<ConsultaOab>(visitante, agora, async () => {
    const alvo = `${o.uf}${o.oab}`;
    if ((await suprimidos([alvo])).has(`oab:${alvo}`)) return REMOVIDO();
    const g = await comCache<Guardado & { nome: string | null }>(`oab:${alvo}`, LIMITES.cacheMin, agora, async () => {
      const r = await lerDjen({ numeroOab: o.oab, ufOab: o.uf, ...periodo(LIMITES.diasOab, agora) }, LIMITES.paginasOab, agora, opts.http);
      const desta = (l: DjenItem["lawyers"][number]) => l.uf?.toUpperCase() === o.uf && onlyDigits(l.oab ?? "").replace(/^0+/, "") === o.oab;
      const nome = r.itens.flatMap((it) => it.lawyers).find((l) => desta(l) && l.name)?.name ?? null;
      // se nenhuma publicação cita esta OAB, mas há listas completas de advogados, a fonte ignorou o filtro
      const conferiveis = r.itens.filter((it) => it.lawyers.length > 0 && it.lawyers.length < 20);
      if (conferiveis.length && !r.itens.some((it) => it.lawyers.some(desta))) throw indisponivel();
      // publicação com lista completa que não cita esta OAB não entra (lista vazia ou cortada em 20 não dá para conferir)
      const certos = r.itens.filter((it) => !conferiveis.includes(it) || it.lawyers.some(desta));
      // o teor não é usado nesta tela: não vai para o cache
      return { janela: janela(LIMITES.diasOab, agora, r.parcial || certos.length < r.itens.length), nome, itens: guardarTodos(certos).map((i) => ({ ...i, texto: null })) };
    });
    const processos = new Map<string, ProcessoDaOab>();
    for (const i of await semSuprimidos(g.itens)) {
      if (!i.processo) continue;
      const atual = processos.get(i.processo);
      // itens já vêm do mais recente para o mais antigo
      if (atual) atual.publicacoes++;
      else processos.set(i.processo, { numero: formatCnj(i.processo), digitos: i.processo, tribunal: i.tribunal, orgao: i.orgao, classe: i.classe, ultimaData: i.data, publicacoes: 1 });
    }
    return { ok: true, dados: { ...g.janela, uf: o.uf, oab: o.oab, advogadoNome: g.nome, processos: [...processos.values()] } };
  });
}

/** Decisões recentes de um tema da lista fechada (src/lib/busca/temas.ts). */
export async function buscarDecisoes(entrada: { tema: string; tribunal?: string | null }, visitante: Visitante, opts: OpcoesConsulta = {}): Promise<Resultado<ConsultaDecisoes>> {
  const tema = temaPorSlug(entrada.tema);
  const tribunal = entrada.tribunal || null;
  if (!tema) return invalida("Escolha um tema da lista.");
  if (tribunal && !TRIBUNAIS_DECISOES.includes(tribunal)) return invalida("Escolha um tribunal da lista.");
  const agora = opts.agora ?? new Date();
  return consultar<ConsultaDecisoes>(visitante, agora, async () => {
    type Achada = Item & { resultado: ResultadoDecisao | null };
    const g = await comCache<{ janela: Janela; itens: Achada[] }>(`decisoes:${tema.slug}:${tribunal ?? ""}`, LIMITES.cacheDecisoesMin, agora, async () => {
      const r = await lerDjen({ texto: tema.frase, ...(tribunal ? { siglaTribunal: tribunal } : {}), ...periodo(LIMITES.diasDecisoes, agora) }, LIMITES.paginasDecisoes, agora, opts.http);
      // o Diário traz toda intimação com a frase: ficam as que são decisão
      const itens = guardarTodos(r.itens)
        .map((i) => ({ ...i, resultado: i.texto ? resultadoDecisao(i.texto) : null }))
        .filter((i) => i.resultado || /senten|ac[oó]rd|decis/i.test(i.tipo));
      return { janela: janela(LIMITES.diasDecisoes, agora, r.parcial), itens };
    });
    const itens = await semSuprimidos(g.itens);
    return {
      ok: true,
      dados: {
        ...g.janela,
        tema,
        tribunal,
        decisoes: itens.map((i) => ({ ...publicacao(i, visitante.comConta), processo: i.processo ? formatCnj(i.processo) : null, processoDigitos: i.processo, resultado: i.resultado, trecho: i.texto ? trechoDe(i.texto) : null })),
      },
    };
  });
}

/** Alvo na forma gravada: 20 dígitos, "UF123456" ou o id do DJEN. */
function lerAlvo(tipo: TipoRemocao, alvo: string): string | null {
  const a = alvo.trim();
  if (tipo === "processo") return digitosCnj(a);
  if (tipo === "publicacao") return /^[\w-]{1,40}$/.test(a) ? a : null;
  const m = /^(?:OAB[\s/-]*)?([a-z]{2})[\s/-]*([\d.]+)$/i.exec(a);
  const o = m ? lerOab(m[1]!, m[2]!) : null;
  return o ? `${o.uf}${o.oab}` : null;
}

const pedidoSchema = z.object({
  tipo: z.enum(["processo", "oab", "publicacao"], "Escolha o que deve ser removido."),
  alvo: z.string().max(60, "Confira o item informado."),
  nome: z.string().trim().min(2, "Informe seu nome.").max(120, "Nome longo demais."),
  email: z.string().trim().toLowerCase().max(200, "E-mail longo demais.").pipe(z.email("Informe um e-mail válido.")),
  motivo: z.string().trim().min(5, "Conte em poucas palavras o motivo.").max(2000, "O motivo deve ter até 2.000 caracteres."),
});

/**
 * Registra o pedido. Enquanto está pendente, o item fica oculto, menos quando já houve pedido recusado para ele
 * ou quando o teto diário do site estourou: aí só some se a análise mantiver. Funciona mesmo sem conta e com a área desligada.
 */
export async function pedirRemocao(pedido: PedidoRemocao, visitante: Visitante): Promise<Resultado<{ protocolo: string; oculto: boolean }>> {
  const p = pedidoSchema.safeParse(pedido);
  if (!p.success) return invalida(p.error.issues[0]!.message);
  const alvo = lerAlvo(p.data.tipo, p.data.alvo);
  if (!alvo) return invalida("Não reconhecemos o item. Informe o número do processo (20 dígitos), a OAB (ex.: SP123456) ou o código da publicação.");
  if (!remocoesPorIp.check(visitante.ip)) return falha("LIMITE", "Muitos pedidos em pouco tempo. Tente novamente em uma hora.", 3600);
  const id = uid();
  const [r] = await sql<{ hides: boolean }>(
    `INSERT INTO audience_busca_removals(id,kind,target,name,email,reason,hides) VALUES($1::uuid,$2,$3,$4,$5,$6,
 NOT EXISTS(SELECT 1 FROM audience_busca_removals WHERE kind=$2 AND target=$3 AND status='recusada')
 AND (SELECT count(*) FROM audience_busca_removals WHERE status='pendente' AND hides AND created_at>now()-interval '24 hours')<$7::int)
 RETURNING hides`,
    id, p.data.tipo, alvo, p.data.nome, p.data.email, p.data.motivo, LIMITES.remocoesAutomaticasPorDia,
  );
  return { ok: true, dados: { protocolo: id, oculto: Boolean(r?.hides) } };
}

/** Só para o admin da plataforma (quem chama faz requirePlatform). Pendentes primeiro. */
export async function listarRemocoes(status?: StatusRemocao): Promise<Remocao[]> {
  const r = await sql<{ id: string; kind: TipoRemocao; target: string; name: string; email: string; reason: string; status: StatusRemocao; created_at: Date; decided_at: Date | null }>(
    "SELECT id,kind,target,name,email,reason,status,created_at,decided_at FROM audience_busca_removals WHERE ($1='' OR status=$1) ORDER BY (status='pendente') DESC,created_at DESC LIMIT 200",
    status ?? "",
  );
  return r.map((x) => ({ id: x.id, tipo: x.kind, alvo: x.target, nome: x.name, email: x.email, motivo: x.reason, status: x.status, criadoEm: x.created_at.toISOString(), decididoEm: x.decided_at?.toISOString() ?? null }));
}

/** Só para o admin da plataforma. 'recusada' volta a mostrar o item. */
export async function decidirRemocao(id: string, status: "mantida" | "recusada", adminId: string): Promise<void> {
  if (status !== "mantida" && status !== "recusada") throw new Error("Decisão inválida.");
  const r = await sql("UPDATE audience_busca_removals SET status=$2,decided_at=now(),decided_by=$3::uuid WHERE id::text=$1 RETURNING id", id, status, adminId);
  if (!r.length) throw new Error("Pedido de remoção não encontrado.");
}

/** Só para o admin da plataforma. Ligar exige os termos aprovados. */
export async function definirInterruptor(ligada: boolean): Promise<void> {
  const r = await sql(
    "UPDATE audience_settings SET busca_enabled=$1 WHERE id=1 AND (NOT $1 OR legal_approved) RETURNING id",
    ligada,
  );
  if (!r.length) throw new Error("Aprove os termos e a política de privacidade antes de ligar a consulta.");
}
