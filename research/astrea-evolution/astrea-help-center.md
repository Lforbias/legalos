# Astrea Help Center — Relatório Completo de Funcionalidades

> **Fonte**: Central de Ajuda Astrea (intercom.help/astreasoftware)
> **Data de coleta**: 2026-11-12
> **Método**: Leitura sistemática de todas as 15 seções da central de ajuda + artigos-chave detalhados
> **Limitações**: Apenas documentação pública; não inclui screenshots ou interação com o app logado

---

## Sumário Executivo

O Astrea é um SaaS jurídico da Aurum voltado para advogados autônomos e escritórios de pequeno/médio porte (até 30 advogados). A documentação pública revela **283+ artigos** organizados em **15 coleções**, cobrindo os seguintes módulos funcionais:

1. Processos e Casos (72 artigos)
2. Publicações e Prazos (26 artigos)
3. Atividades e Produtividade (34 artigos)
4. Atendimentos (11 artigos)
5. Contatos e Clientes (20 artigos)
6. Controle de Finanças (24 artigos)
7. Documentos e Arquivos (9 artigos)
8. Relatórios e Indicadores (17 artigos)
9. IAs do Astrea / Jux (5 artigos)
10. Conta, Usuários e Plano (60 artigos)
11. Astrea no Celular (17 artigos)
12. Boas Práticas (21 artigos)
13. Segurança e Privacidade (coleção adicional)
14. Novidades e Atualizações (coleção adicional)
15. Integrações (dentro de Conta/Plano)

---

## 1. PROCESSOS E CASOS (72 artigos)

### 1.1 Cadastro e Busca de Processos

**Formas de cadastrar um processo:**
- **Busca por número CNJ**: O sistema consulta tribunais automaticamente, importando dados do processo (partes, movimentações, classe, assunto). Suporta processos de 1ª e 2ª instância.
- **Busca pela OAB**: Localiza todos os processos vinculados a um número OAB.
- **Cadastro manual**: Para processos não encontrados automaticamente (extrajudiciais, administrativos).
- **Cadastro em lote**: Importação massiva via planilha/CSV.

**Busca avançada por número CNJ** (artigo detalhado lido):
- Campo de busca aceita número CNJ formatado ou não
- Sistema consulta tribunal correspondente (baseado no segmento do CNJ)
- Preenche automaticamente: partes, classe processual, assunto, vara/tribunal, data de distribuição
- Permite edição antes de salvar
- Suporta busca por número antigo/unificado

### 1.2 Andamentos Automáticos

**Sistema de monitoramento** (artigo detalhado lido):
- Astrea monitora automaticamente tribunais conveniados
- Andamentos são importados periodicamente (frequência varia por tribunal)
- Notificações push/email quando novo andamento chega
- Possibilidade de "tratar" andamentos: marcar como lido, relevante, irrelevante
- Tratamento com IA disponível nos planos Company/VIP: classificação automática de relevância

**Fluxo de tratamento:**
1. Andamento chega automaticamente → aparece na Central de Alertas
2. Usuário abre o andamento → lê o conteúdo
3. Opções: marcar como lido, criar tarefa a partir do andamento, compartilhar
4. Nos planos Company/VIP: IA sugere classificação e ações

**Tribunais disponíveis**: Artigo específico lista todos os tribunais conveniados (TRFs, TJs estaduais, tribunais superiores, trabalhistas).

### 1.3 Gestão da Ficha do Processo

A "ficha" é a tela central de cada processo/caso, contendo:
- **Dados principais**: número, classe, assunto, vara, partes
- **Abas/boxes**: Andamentos, Publicações, Prazos, Atividades, Documentos, Financeiro, Atendimentos
- **Campos personalizáveis**: etiquetas, responsáveis, equipe
- **Ações**: encerrar, reabrir, excluir, tornar público/privado

### 1.4 Gestão em Lote
- Filtrar processos por múltiplos critérios
- Ações em lote: atribuir responsável, adicionar etiqueta, encerrar, excluir
- Exportação de lista para relatório

### 1.5 Recursos e Desdobramentos
- Vincular processos pai/filho (recursos, desdobramentos, incidentes)
- Manter histórico hierárquico

### 1.6 Certificado Digital
- Integração com certificado digital A1/A3 para consultas automatizadas em tribunais que exigem autenticação

---

## 2. PUBLICAÇÕES E PRAZOS (26 artigos)

### 2.1 Publicações

**Sistema de captura** (artigo detalhado lido):
- Astrea monitora diários oficiais e sistemas eletrônicos (DJe, PJe)
- Publicações são vinculadas automaticamente aos processos cadastrados
- Suporta intimações eletrônicas via PJe

**Tipos de publicação capturados**:
- Publicações de diário oficial (DJe)
- Intimações eletrônicas (PJe) — requerem certificado digital
- Andamentos que geram prazos

**Detecção inteligente (IA)**:
- Nos planos Company/VIP: IA identifica automaticamente se publicação gera prazo
- Sugere tipo de prazo e contagem
- Classifica urgência

**Tratamento de publicações**:
- Abrir publicação → ler conteúdo
- Vincular a processo (se não vinculada automaticamente)
- Criar prazo a partir da publicação
- Tratar com IA (Company/VIP): IA extrai informações relevantes

### 2.2 Prazos

**Diferenciação por plano**:
- **Up/Smart**: Prazos criados manualmente a partir de publicações; contagem básica
- **Company/VIP**: Criação automática de prazos; contagem inteligente com feriados; workflows de tratamento

**Funcionalidades de prazos**:
- Contagem automática de prazos (dias úteis/corridos, com feriados)
- Alertas de vencimento próximo
- Delegação de prazos para membros da equipe
- Prazos aparecem na agenda e no kanban
- Status: pendente, em andamento, cumprido, perdido

---

## 3. ATIVIDADES E PRODUTIVIDADE (34 artigos)

### 3.1 Agenda

**Visualizações**:
- Dia, semana, mês
- Sincronização bidirecional com Google Calendar, Apple Calendar, Outlook
- Impressão da agenda
- Eventos de agenda vs. tarefas — são entidades diferentes

### 3.2 Tarefas e Eventos

**Tarefas**:
- Criar tarefa avulsa ou vinculada a processo/caso/atendimento
- Tarefas recorrentes (diária, semanal, mensal, personalizada)
- Listas de tarefas agrupadas
- Delegação para outros membros
- Comentários em tarefas (colaboração)
- Etiquetas para categorização
- Status: pendente, em andamento, concluída

**Eventos**:
- Audiências, reuniões, compromissos
- Vinculação a processos
- Lembretes configuráveis

### 3.3 Gestão Kanban (artigo detalhado lido)

**Conceito**: Quadros visuais estilo Kanban para organizar atividades por etapas.

**Funcionalidades**:
- Quadros personalizáveis com colunas definidas pelo usuário
- Cards representam tarefas/atividades
- Arrastar e soltar entre colunas
- Filtros por responsável, etiqueta, período
- Visão pessoal ou da equipe

**Diferenciação por plano**:
- **Up**: 1 quadro pessoal
- **Smart**: Múltiplos quadros pessoais
- **Company/VIP**: Quadros compartilhados com equipe + automações

**Uso como CRM básico** (documentado nas boas práticas):
- Quadro com colunas: Prospecção → Contato → Proposta → Negociação → Fechado
- Cards = potenciais clientes
- Artigo de boas práticas ensina a usar Kanban como funil comercial

### 3.4 Workflows (artigo detalhado lido)

**Disponibilidade**: Apenas planos Company e VIP.

**Conceito**: Automação de fluxos de trabalho com checklists sequenciais.

**Como funciona**:
1. Criar modelo de workflow (template)
2. Definir etapas sequenciais com checklists
3. Cada etapa pode gerar tarefas automaticamente
4. Atribuir responsáveis por etapa
5. Vincular workflow a processo/caso
6. Acompanhar progresso visual

**Exemplos de uso documentados**:
- Novo processo: abertura → documentação → petição → protocolo → acompanhamento
- Onboarding de cliente: contrato → documentos → procuração → cadastro
- Encerramento de processo: verificar pendências → arquivar → comunicar cliente

**Diferença Workflow vs. Kanban**:
- Kanban: visão de STATUS (onde está agora)
- Workflow: visão de PROCESSO (o que fazer em sequência)

### 3.5 Área de Trabalho
- Dashboard pessoal com resumo de atividades pendentes
- Widgets configuráveis

### 3.6 Central de Alertas
- Notificações centralizadas de todas as áreas
- Andamentos novos, prazos próximos, tarefas delegadas, publicações

### 3.7 Central de Comentários
- Visualização de todos os comentários feitos em tarefas e atividades
- Facilita comunicação interna da equipe

---

## 4. ATENDIMENTOS (11 artigos)

### 4.1 Conceito (artigo detalhado lido)

O módulo de Atendimentos é um registro rápido e flexível de interações com clientes, criado a partir de sugestões de usuários.

**O que pode ser registrado**:
- Primeiro atendimento / entrevista inicial
- Conversas, troca de e-mails e mensagens
- Negociações
- Troca de informações entre advogados (comunicação interna)

**Campos do atendimento**:
- Nome do cliente (obrigatório)
- Assunto
- Anotações (texto livre)
- Etiquetas
- Vinculação a processos, casos ou outros atendimentos

### 4.2 Fluxo de Trabalho Documentado

1. **Criar atendimento**: Menu lateral → Atendimentos → Adicionar, OU ícone (+) no menu superior
2. **Preencher campos**: cliente, assunto, anotações, etiquetas
3. **Salvar**: Registrado em Atendimentos, ficha do cliente e ficha do processo vinculado
4. **Evoluir**: Adicionar novos registros ao mesmo atendimento
5. **Vincular**: Associar a caso ou processo quando houver evolução
6. **Criar tarefas**: A partir do atendimento, delegar ações
7. **Filtrar**: Por data, etiqueta ou status (Em andamento / Fechado)

### 4.3 Gestão

- Encerrar e reabrir atendimentos
- Filtrar por múltiplos critérios
- Marcar como importantes
- Vincular documentos
- Criar tarefas a partir de atendimentos
- Transformar atendimento em caso ou processo (via API)

---

## 5. CONTATOS E CLIENTES (20 artigos)

### 5.1 Gestão de Contatos
- Adicionar contato (pessoa física/jurídica)
- Campos: nome, CPF/CNPJ, e-mail, telefone, endereço, dados complementares
- Mesclar contatos duplicados
- Filtrar por múltiplos critérios
- Extrair relatório de clientes
- Extrair endereços de e-mail
- Editar, imprimir, excluir contatos

### 5.2 Portal do Cliente (App)
- App mobile para clientes acompanharem seus processos
- Configuração de notificações de andamentos e publicações
- Envio de documentos pelo portal
- Cliente acompanha status do processo em tempo real

### 5.3 Ferramentas Inteligentes
- **Tradução do Juridiquês com IA**: Traduz linguagem jurídica complexa para linguagem acessível ao cliente
  - Configuração por escritório
  - Envio individual por WhatsApp
  - Aprovação antes de enviar (controle de qualidade)
- **WhatsApp integrado**: Envio de informações do Astrea via WhatsApp Web
- **Compartilhamento via WhatsApp Web**: Compartilhar dados direto da plataforma

### 5.4 Relacionamento
- Parabenizar clientes no aniversário (automatização de data)
- Emitir recibos para clientes

---

## 6. CONTROLE DE FINANÇAS (24 artigos)

### 6.1 Configuração Inicial (artigo detalhado lido)

**Passos para começar**:
1. Configurar categorias financeiras (customizáveis)
2. Configurar centros de custo
3. Configurar contas bancárias
4. Cadastrar entradas do mês (honorários, recebimentos)
5. Cadastrar gastos recorrentes (automatizado)
6. Acompanhar com filtros

### 6.2 Gestão de Honorários
- **Cálculo de horas trabalhadas**: Timesheet para registro de horas por processo/cliente
- **Registro de honorários**: Valores acordados, tipos de cobrança (fixo, por hora, êxito)
- **Controle de recebimento**: Acompanhar pagamentos recebidos vs. pendentes
- **Dedução de impostos**: Configurar impostos incidentes sobre honorários (ISS, IR, etc.)

### 6.3 Receitas e Despesas
- **Lançamento de entradas**: Receitas avulsas ou vinculadas a processos
- **Lançamento de saídas**: Despesas do escritório
- **Fluxo de caixa**: Visão consolidada de entradas x saídas
- **Reembolso de custas**: Controlar adiantamento e reembolso de custas processuais
- **Despesas processuais**: Vincular despesas a processos específicos

### 6.4 Boletos e Faturas
- **Emissão de boletos**: Gerar boletos diretamente no Astrea
- **Credenciamento**: Processo para habilitar emissão de boletos
- **Boletos no fechamento de fatura**: Gerar boleto automaticamente ao fechar fatura
- **Boletos recorrentes**: Automatizar cobranças periódicas
- **Cancelamento de boletos**: Cancelar boletos emitidos
- **Régua de cobrança**: Configurar sequência automática de lembretes de pagamento
- **Controle de faturas**: Acompanhar pagamento das faturas emitidas
- **Profissionalizar cobrança**: Faturas detalhadas com serviços prestados

### 6.5 Análises Gerenciais
- Relatórios financeiros para o escritório
- Relatórios por cliente
- Visão de lucratividade por área/cliente/processo

---

## 7. DOCUMENTOS E ARQUIVOS (9 artigos)

### 7.1 Gestão de Documentos
- Adicionar documentos (upload) vinculados a processos/casos
- Excluir documentos
- Filtrar documentos por tipo, data, processo

### 7.2 Modelos de Documentos
- Criar modelos (templates) com variáveis automáticas
- Integração com Google Docs para edição
- Imprimir documentos a partir de modelos
- Integração com Google Drive para armazenamento

---

## 8. RELATÓRIOS E INDICADORES (17 artigos)

### 8.1 Relatórios
- Gerar relatórios customizados
- Imprimir relatórios
- Extrair dados para planilha

### 8.2 Indicadores Pessoais
- Produtividade individual
- Atividades concluídas por período
- Métricas de desempenho pessoal

### 8.3 Gestão Estratégica (muitos exclusivos Company/VIP)
- **Processos cadastrados**: Evolução temporal
- **Processos encerrados**: Análise de conclusões
- **Distribuição por responsável**: Carga de trabalho por advogado
- **Atividades por responsável**: Produtividade da equipe
- **Processos por cliente**: Concentração de demandas
- **KPIs do escritório**: Indicadores-chave de performance

---

## 9. IAs DO ASTREA / JUX (5 artigos)

### 9.1 Jurisprudência com Jux
- **Panorama de decisões**: Busca inteligente de jurisprudência com IA conversacional
- **Fundamentação jurídica**: IA auxilia na construção de argumentos com base em decisões existentes
- Interface conversacional (chat com a IA)
- Contextualização de resultados

### 9.2 Peças Jurídicas com Jux
- Criação de peças jurídicas assistida por IA
- Geração de minutas, petições e documentos
- Sugestões de argumentação baseada em jurisprudência

---

## 10. CONTA, USUÁRIOS E PLANO (60 artigos)

### 10.1 Gestão de Usuários e Equipes

**4 perfis de acesso**:
1. **Administrador**: Acesso total; gerencia usuários, plano e configurações
2. **Advogado com autonomia**: Acesso completo aos dados; não gerencia plano/usuários
3. **Advogado supervisionado**: Acesso restrito aos processos/clientes atribuídos
4. **Colaborador**: Acesso limitado; executa tarefas delegadas, não acessa dados sensíveis

### 10.2 Dados de Perfil
- Autenticação de dois fatores (2FA)
- Exportação de dados pessoais (LGPD)

### 10.3 Plano e Faturamento

**Planos Astrea**:
| Recurso | Light (grátis) | Up | Smart | Company | VIP |
|---------|----------------|-----|-------|---------|-----|
| Processos/Casos | Limitado | Ilimitado | Ilimitado | Ilimitado | Ilimitado |
| Andamentos automáticos | Básico | Sim | Sim | Sim | Sim |
| Prazos - criação | Manual | Manual | Manual | Automático | Automático |
| Quadros Kanban | — | 1 pessoal | Múltiplos pessoais | Compartilhados | Compartilhados |
| Workflows | — | — | — | Sim | Sim |
| Indicadores avançados | — | — | — | Sim | Sim |
| Tratamento IA publicações | — | — | — | Sim | Sim |
| Jux (IA) | — | Limitado | Sim | Sim | Sim |
| Portal do Cliente | — | — | Sim | Sim | Sim |
| Boletos/Faturas | — | — | Sim | Sim | Sim |
| Usuários | 1 | 1-2 | 1-5 | 3-15 | 5-30 |

**Turbos**: Compras avulsas para créditos extras de IA, boletos, etc.

### 10.4 Migração de Dados
- Importação de outro sistema jurídico
- Importação via planilha (CSV)
- Migração específica do Themis (outro software)

### 10.5 Integrações
- **AASP**: Integração com Associação dos Advogados de SP
- **Clieent CRM**: Integração com CRM externo
- Google Calendar, Apple Calendar, Outlook (sincronização de agenda)
- Google Docs / Google Drive (documentos)
- WhatsApp Web (comunicação)
- Certificado digital A1/A3 (consulta tribunais)

---

## 11. ASTREA NO CELULAR (17 artigos)

### 11.1 App Mobile
- Primeiros passos no app
- Gestão de atividades mobile
- Gestão de contatos
- Gestão de atendimentos
- Notificações push

### 11.2 Funcionalidades Mobile
- Vincular e buscar processos
- Visualizar documentos
- Ver publicações
- Acompanhar financeiro
- Consultar indicadores

---

## 12. BOAS PRÁTICAS (21 artigos)

### Artigos Relevantes para UX/Fluxos:
- **Portal do Cliente**: Melhores práticas de uso
- **Gestão de atividades**: Organização eficiente
- **Gestão de prazos**: Metodologias recomendadas
- **Permissões**: Configuração ideal de perfis
- **Etiquetas**: Estratégia de categorização
- **Kanban como CRM básico**: Uso criativo do Kanban para gestão comercial
- **Workflows**: Melhores práticas de automação
- **Metodologia GTD**: Getting Things Done aplicado ao Astrea

---

## 13. ANÁLISE DE PADRÕES UX IDENTIFICADOS

### 13.1 Navegação Principal
- **Menu lateral esquerdo**: Navegação principal entre módulos
- **Menu superior direito**: Ações rápidas (ícone +) para criar processo, tarefa, evento, atendimento
- **Central de Alertas**: Sino de notificações no topo
- **Busca global**: Campo de busca no topo

### 13.2 Paradigma de "Ficha"
O Astrea usa o conceito de "ficha" como padrão central:
- **Ficha do processo**: Hub central com abas para tudo relacionado ao processo
- **Ficha do cliente**: Centraliza informações do contato com abas
- **Ficha do atendimento**: Registro com histórico e vinculações
- Cada ficha tem boxes/abas temáticas (andamentos, documentos, financeiro, etc.)

### 13.3 Padrões de Criação
Duas vias de criação para a maioria das entidades:
1. Via módulo específico (menu lateral → módulo → botão "Adicionar")
2. Via ação rápida (ícone + no topo → selecionar tipo)

### 13.4 Padrão de Vinculação
Forte modelo relacional onde entidades se vinculam:
- Processo ↔ Cliente ↔ Atendimento ↔ Documentos ↔ Tarefas ↔ Financeiro
- Tudo converge para a "ficha" de cada entidade

### 13.5 Padrões de Filtro
Filtros recorrentes em todos os módulos:
- Data (período)
- Status (aberto/fechado/em andamento)
- Responsável
- Etiquetas
- Cliente

### 13.6 Modelo de Feature Gating
Estratégia clara de restrição por plano:
- **Light**: Funcionalidades básicas (isca para conversão)
- **Up/Smart**: Funcionalidades operacionais completas
- **Company/VIP**: Automação, IA e gestão de equipes

---

## 14. INVENTÁRIO DE ENTIDADES PRINCIPAIS DO ASTREA

| Entidade | Descrição | Vinculações |
|----------|-----------|-------------|
| Processo | Ação judicial monitorada | Clientes, andamentos, publicações, prazos, tarefas, documentos, financeiro, atendimentos |
| Caso | Demanda extrajudicial ou administrativa | Clientes, tarefas, documentos, financeiro, atendimentos |
| Contato/Cliente | Pessoa física ou jurídica | Processos, casos, atendimentos, financeiro, portal |
| Atendimento | Registro de interação com cliente | Clientes, processos, casos, tarefas, documentos |
| Tarefa | Atividade a ser executada | Processos, casos, atendimentos, responsável, etiquetas |
| Evento | Compromisso de agenda | Processos, agenda, lembretes |
| Publicação | Comunicação oficial de tribunal | Processos, prazos |
| Prazo | Deadline processual | Processos, publicações, tarefas |
| Andamento | Movimentação processual | Processos, tratamento |
| Documento | Arquivo anexado | Processos, casos, atendimentos, modelos |
| Honorário | Valor acordado com cliente | Processos, clientes, financeiro |
| Receita/Despesa | Lançamento financeiro | Categorias, centros de custo, processos |
| Boleto/Fatura | Instrumento de cobrança | Clientes, honorários |
| Quadro Kanban | Board visual | Cards (tarefas), colunas (etapas) |
| Workflow | Fluxo automatizado | Processos, casos, checklists, tarefas |
| Etiqueta | Tag de categorização | Todas as entidades |

---

## 15. MAPA DE FUNCIONALIDADES PARA COMPARAÇÃO COM LEGALOS

### Módulo 1: Gestão Processual
- [x] Cadastro por CNJ (automático)
- [x] Cadastro por OAB
- [x] Cadastro manual
- [x] Cadastro em lote
- [x] Monitoramento automático de tribunais
- [x] Importação de andamentos
- [x] Ficha completa do processo
- [x] Gestão de recursos e desdobramentos
- [x] Processos público/privado/equipe
- [x] Encerramento e reabertura
- [x] Certificado digital A1/A3

### Módulo 2: Publicações e Prazos
- [x] Captura automática de publicações (DJe)
- [x] Intimações eletrônicas (PJe)
- [x] Detecção inteligente de prazos (IA - Company/VIP)
- [x] Contagem automática de prazos
- [x] Tratamento de publicações com IA (Company/VIP)
- [x] Alertas de vencimento

### Módulo 3: Atividades
- [x] Agenda com múltiplas visualizações
- [x] Sincronização com calendários externos
- [x] Tarefas com delegação
- [x] Tarefas recorrentes
- [x] Comentários em tarefas
- [x] Gestão Kanban (variável por plano)
- [x] Workflows com checklists (Company/VIP)

### Módulo 4: CRM / Atendimentos
- [x] Registro de atendimentos
- [x] Histórico de interações
- [x] Vinculação a processos/casos
- [x] Etiquetas
- [x] Kanban como CRM básico

### Módulo 5: Contatos e Clientes
- [x] Cadastro completo (PF/PJ)
- [x] Portal do cliente (app)
- [x] Tradução do juridiquês (IA)
- [x] WhatsApp integrado
- [x] Aniversários
- [x] Recibos

### Módulo 6: Financeiro
- [x] Honorários (fixo, hora, êxito)
- [x] Timesheet (horas trabalhadas)
- [x] Receitas e despesas
- [x] Fluxo de caixa
- [x] Emissão de boletos
- [x] Faturas e régua de cobrança
- [x] Dedução de impostos
- [x] Reembolso de custas

### Módulo 7: Documentos
- [x] Upload e gestão de arquivos
- [x] Modelos com variáveis
- [x] Integração Google Docs
- [x] Integração Google Drive

### Módulo 8: Relatórios e Indicadores
- [x] Relatórios customizáveis
- [x] Indicadores pessoais
- [x] Gestão estratégica (Company/VIP)
- [x] KPIs do escritório

### Módulo 9: IA (Jux)
- [x] Busca de jurisprudência conversacional
- [x] Criação de peças jurídicas assistida
- [x] Tradução do juridiquês
- [x] Detecção inteligente de publicações
- [x] Tratamento automático de andamentos

### Módulo 10: Administração
- [x] 4 perfis de acesso (admin, advogado autônomo, supervisionado, colaborador)
- [x] 2FA
- [x] Exportação LGPD
- [x] Migração de dados
- [x] Integrações externas

---

## 16. OPORTUNIDADES PARA EVOLUTION 1.0

### 16.1 Pontos Fortes do Astrea a Considerar
1. **Modelo de ficha centralizada**: Excelente para contexto do processo
2. **Vinculação cruzada**: Todas as entidades se conectam
3. **Progressão de planos**: Feature gating inteligente que incentiva upgrade
4. **Ação rápida (+)**: Criação de qualquer entidade de qualquer tela
5. **Workflows para automação**: Diferencial competitivo nos planos superiores
6. **Portal do Cliente**: Diferencial de transparência
7. **Tradução do juridiquês**: Inovação de IA aplicada ao cliente final

### 16.2 Lacunas e Oportunidades
1. **CRM limitado**: Kanban como CRM é gambiarra; oportunidade para CRM real
2. **Financeiro básico**: Não é um ERP; oportunidade para contabilidade mais robusta
3. **Relatórios estáticos**: Dashboards interativos seriam diferencial
4. **Sem automação de documentos avançada**: Oportunidade para document automation
5. **Portal do Cliente limitado**: Apenas visualização; oportunidade para interação
6. **Sem gestão de equipe real**: Oportunidade para RH/administrativo
7. **Sem contabilidade**: Oportunidade para módulo contábil integrado
8. **Sem gestão de contratos**: Lifecycle management de contratos
9. **Integrações limitadas**: Poucos ERPs, CRMs e ferramentas externas

### 16.3 Mapeamento para Departamentos Evolution 1.0

| Departamento Evolution | Funcionalidades Astrea Equivalentes |
|----------------------|--------------------------------------|
| **Jurídico** | Processos, Casos, Publicações, Prazos, Andamentos, Jux, Documentos jurídicos |
| **Controladoria** | Relatórios, Indicadores, KPIs, Gestão estratégica |
| **Atendimento** | Atendimentos, Portal do Cliente, Tradução juridiquês, WhatsApp |
| **Comercial** | Kanban-CRM (improvisado), Contatos, Aniversários |
| **Financeiro & Contábil** | Honorários, Receitas/Despesas, Boletos/Faturas, Fluxo de caixa |
| **Administração & Gestão** | Usuários/Equipes, Perfis, Configurações, Agenda, Tarefas |

---

## 17. NOTAS METODOLÓGICAS

### Fontes Consultadas
- Central de Ajuda Astrea: todas as 15 coleções com 283+ artigos catalogados
- 7 artigos lidos em profundidade:
  1. Cadastro de processos por CNJ
  2. Tratamento de andamentos automáticos
  3. Módulo de publicações
  4. Gestão Kanban
  5. Workflows
  6. Módulo de atendimentos
  7. Primeiros passos no financeiro

### Limitações
- Sem acesso ao app logado (necessita autenticação do usuário)
- Screenshots não capturados da UI real
- Informações baseadas exclusivamente em documentação pública
- Preços e limites exatos de planos não verificados (dados comerciais mudam)
- Alguns artigos retornaram 404 (conteúdo potencialmente atualizado/removido)

### Data de Referência
- Artigos com datas entre 2019 e 2026
- Astrea atualiza funcionalidades regularmente; informações podem estar defasadas
