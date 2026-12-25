/**
 * Perfil "escritorio" (/api/mcp?modo=escritorio): a rotina do dia em um catálogo curto, só leitura e proposta.
 * Nada é gravado sem aprovação na tela. As demais ferramentas continuam no endereço padrão.
 */
export const OFFICE_PROFILE: ReadonlySet<string> = new Set([
  // meu dia
  "hoje", "indicadores_escritorio", "agenda", "listar_prazos", "listar_tarefas", "audiencias_sem_resultado", "listar_equipe",
  // processo e documentos
  "buscar_processos", "ver_processo", "andamentos_do_processo", "buscar_documentos", "ler_documento", "link_para_anexar", "listar_assinaturas",
  // cliente e atendimento
  "buscar_clientes", "ver_cliente", "listar_conversas_chat", "ler_conversa_chat",
  // financeiro
  "resumo_financeiro", "buscar_lancamentos", "inadimplencia",
  // propostas (nada vale sem aprovação)
  "propor_tarefa", "propor_prazo", "propor_cumprimento_prazo", "propor_compromisso", "propor_resultado_audiencia", "propor_anotacao", "propor_minuta",
  "propor_cliente", "propor_atualizacao_cliente", "propor_atualizacao_processo", "propor_parte_processo", "propor_assinatura", "propor_lancamento", "propor_mensagem_cliente",
  "listar_propostas", "ver_proposta",
  // manual
  "como_usar_o_sistema",
]);
