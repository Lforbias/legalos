import type { SectorDefinition, SectorKey } from "./types";

/** Os 19 setores do LegalOS. A ordem é a de exibição para o modelo. */
export const SECTORS: readonly SectorDefinition[] = [
  { key: "fundacao_admin", label: "Fundação e administração", description: "Equipe, membros e notificações da pessoa conectada." },
  { key: "clientes_partes", label: "Clientes e partes", description: "Buscar, ver, cadastrar e atualizar clientes e partes." },
  { key: "processos_casos", label: "Processos e casos", description: "Buscar e ver processos, andamentos, notas, vínculos e recursos; propor cadastro, anotação e andamento." },
  { key: "prazos_tarefas_agenda", label: "Prazos, tarefas e agenda", description: "Prazos, compromissos, tarefas e atividades; resumo do dia; propor tarefas, prazos e compromissos." },
  { key: "documentos_modelos", label: "Documentos e modelos", description: "Buscar documentos e conteúdo, modelos e autotextos; propor minutas e petições em rascunho." },
  { key: "financeiro_honorarios", label: "Financeiro e honorários", description: "Resumo financeiro, lançamentos, contas, categorias e centros de custo." },
  { key: "comercial_crm", label: "Comercial e CRM", description: "Oportunidades comerciais e funil." },
  { key: "atendimento_whatsapp", label: "Atendimento e WhatsApp", description: "Conversas de WhatsApp e e-mail de atendimento: listar, ler e sugerir respostas (nunca envia)." },
  { key: "portal_cliente", label: "Portal do cliente", description: "Publicações e pendências do portal do cliente." },
  { key: "gestao_controladoria", label: "Gestão e controladoria", description: "Indicadores do escritório, produtividade e carga da equipe, quadros de gestão." },
  { key: "automacoes_workflows", label: "Automações e workflows", description: "Regras e pacotes de workflow; propor execução de pacote." },
  { key: "ia_rute", label: "IA e RUTE", description: "Propostas da RUTE (situação e resultado) e biblioteca de instruções do escritório." },
  { key: "cowork", label: "Cowork e colaboração", description: "Canais, mensagens internas e reuniões da equipe." },
  { key: "tribunais_monitoramento", label: "Tribunais e monitoramento", description: "Intimações, comunicações processuais e cobertura dos conectores de tribunais." },
  { key: "importacao_integracoes", label: "Importação e integrações", description: "Importações, APIs e integrações externas." },
  { key: "calculos_juridicos", label: "Cálculos jurídicos", description: "Cálculos e índices de atualização monetária." },
  { key: "portal_publico", label: "Portal público", description: "Consultas públicas e páginas abertas do escritório." },
  { key: "infra_seguranca", label: "Infraestrutura e segurança", description: "Trilha de auditoria, segurança e saúde operacional." },
  { key: "jurimetria", label: "Jurimetria", description: "Análises estatísticas de decisões, varas e tribunais." },
];

/**
 * Ferramenta do catálogo da RUTE → setor. Toda ferramenta exposta pelo gateway PRECISA estar aqui
 * (o teste do registro falha se uma ferramenta nova ficar sem setor).
 * Ficam de fora de propósito: `capacidades` (descoberta da lista única, substituída pelas meta-ferramentas)
 * e todas as de escopo "execute" (gravam sem aprovação; cada uma tem um propor_* equivalente).
 */
export const TOOL_SECTOR: Readonly<Record<string, SectorKey>> = {
  // fundacao_admin
  listar_equipe: "fundacao_admin",
  minhas_notificacoes: "fundacao_admin",
  // clientes_partes
  buscar_clientes: "clientes_partes",
  ver_cliente: "clientes_partes",
  listar_etiquetas_clientes: "clientes_partes",
  propor_cliente: "clientes_partes",
  propor_atualizacao_cliente: "clientes_partes",
  // processos_casos
  buscar_processos: "processos_casos",
  ver_processo: "processos_casos",
  andamentos_do_processo: "processos_casos",
  listar_notas_processo: "processos_casos",
  buscar_nos_autos: "processos_casos",
  listar_processos_vinculados: "processos_casos",
  listar_recursos_processo: "processos_casos",
  propor_processo: "processos_casos",
  propor_anotacao: "processos_casos",
  propor_andamento: "processos_casos",
  // prazos_tarefas_agenda
  hoje: "prazos_tarefas_agenda",
  organizar_dia: "prazos_tarefas_agenda",
  listar_prazos: "prazos_tarefas_agenda",
  ver_prazo: "prazos_tarefas_agenda",
  agenda: "prazos_tarefas_agenda",
  ver_compromisso: "prazos_tarefas_agenda",
  listar_tarefas: "prazos_tarefas_agenda",
  ver_tarefa: "prazos_tarefas_agenda",
  listar_atividades: "prazos_tarefas_agenda",
  ver_detalhes_atividade: "prazos_tarefas_agenda",
  listar_tipos_tarefa: "prazos_tarefas_agenda",
  listar_etiquetas_tarefa: "prazos_tarefas_agenda",
  listar_etapas_tarefa: "prazos_tarefas_agenda",
  ver_classificacao_tarefa: "prazos_tarefas_agenda",
  historico_tarefa: "prazos_tarefas_agenda",
  propor_tarefa: "prazos_tarefas_agenda",
  propor_prazo: "prazos_tarefas_agenda",
  propor_compromisso: "prazos_tarefas_agenda",
  propor_atualizacao_compromisso: "prazos_tarefas_agenda",
  propor_cancelamento_compromisso: "prazos_tarefas_agenda",
  propor_situacao_compromisso: "prazos_tarefas_agenda",
  propor_atualizacao_tarefa: "prazos_tarefas_agenda",
  propor_situacao_tarefa: "prazos_tarefas_agenda",
  propor_comentario_tarefa: "prazos_tarefas_agenda",
  propor_etapa_tarefa: "prazos_tarefas_agenda",
  propor_checklist_tarefa: "prazos_tarefas_agenda",
  propor_colaborador_tarefa: "prazos_tarefas_agenda",
  propor_recorrencia_tarefa: "prazos_tarefas_agenda",
  propor_registro_horas: "prazos_tarefas_agenda",
  // documentos_modelos
  buscar_documentos: "documentos_modelos",
  buscar_conteudo_documentos: "documentos_modelos",
  ler_documento: "documentos_modelos",
  listar_modelos_documento: "documentos_modelos",
  ver_modelo_documento: "documentos_modelos",
  listar_autotextos: "documentos_modelos",
  propor_autotexto: "documentos_modelos",
  propor_modelo_documento: "documentos_modelos",
  propor_minuta: "documentos_modelos",
  propor_peticao: "documentos_modelos",
  propor_envio_para_revisao: "documentos_modelos",
  // financeiro_honorarios
  resumo_financeiro: "financeiro_honorarios",
  buscar_lancamentos: "financeiro_honorarios",
  listar_contas_financeiras: "financeiro_honorarios",
  listar_categorias_financeiras: "financeiro_honorarios",
  listar_centros_custo: "financeiro_honorarios",
  propor_conta_financeira: "financeiro_honorarios",
  propor_categoria_financeira: "financeiro_honorarios",
  propor_centro_custo: "financeiro_honorarios",
  // comercial_crm
  buscar_oportunidades: "comercial_crm",
  ver_oportunidade: "comercial_crm",
  propor_oportunidade: "comercial_crm",
  // atendimento_whatsapp
  listar_conversas_chat: "atendimento_whatsapp",
  ler_conversa_chat: "atendimento_whatsapp",
  dados_atendimento_chat: "atendimento_whatsapp",
  recursos_chat: "atendimento_whatsapp",
  sugerir_atendimento_chat: "atendimento_whatsapp",
  listar_atendimentos_email: "atendimento_whatsapp",
  ler_atendimento_email: "atendimento_whatsapp",
  // gestao_controladoria
  indicadores_escritorio: "gestao_controladoria",
  produtividade_equipe: "gestao_controladoria",
  carga_equipe: "gestao_controladoria",
  propor_quadro_kanban: "gestao_controladoria",
  // automacoes_workflows
  listar_pacotes_workflow: "automacoes_workflows",
  listar_regras_workflow: "automacoes_workflows",
  ver_regra_workflow: "automacoes_workflows",
  propor_execucao_workflow: "automacoes_workflows",
  // ia_rute
  listar_propostas: "ia_rute",
  ver_proposta: "ia_rute",
  biblioteca_do_escritorio: "ia_rute",
  // tribunais_monitoramento (as do Box só aparecem quando o Box estiver disponível)
  listar_intimacoes: "tribunais_monitoramento",
  ver_intimacao: "tribunais_monitoramento",
  caixa_v3_listar: "tribunais_monitoramento",
  caixa_v3_ver: "tribunais_monitoramento",
  caixa_v3_cobertura: "tribunais_monitoramento",
};

/** Ferramentas do catálogo da RUTE que o gateway não expõe de propósito (ver comentário de TOOL_SECTOR). */
export const GATEWAY_EXCLUDED = new Set(["capacidades"]);
