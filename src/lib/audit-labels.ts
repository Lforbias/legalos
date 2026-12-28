/** Nomes em português para a trilha de auditoria (o código continua sendo o que se grava no banco). */
export const AUDIT_SUBJECTS = [
  { key: "acesso", label: "Acesso e senha", prefixes: ["auth.", "user."] },
  { key: "equipe", label: "Equipe e convites", prefixes: ["invitation.", "member.", "role.", "team.", "professional."] },
  { key: "escritorio", label: "Escritório e configurações", prefixes: ["organization.", "org.", "custom_field.", "task_type.", "task_label.", "workflow_package.", "case_department.", "pilot."] },
  { key: "clientes", label: "Clientes e oportunidades", prefixes: ["client.", "client_update.", "lead.", "proposal.", "comercial.", "registry."] },
  { key: "processos", label: "Processos", prefixes: ["case.", "case_note.", "court.", "court_system.", "datajud.", "djen.", "public_djen."] },
  { key: "prazos", label: "Prazos e agenda", prefixes: ["deadline.", "agenda."] },
  { key: "tarefas", label: "Tarefas", prefixes: ["task.", "activity.", "kanban.", "time.", "goal."] },
  { key: "publicacoes", label: "Publicações e intimações", prefixes: ["notice.", "notice_whatsapp.", "central."] },
  { key: "documentos", label: "Documentos, modelos e exportações", prefixes: ["document.", "template.", "letterhead.", "snippet.", "dossier.", "export.", "report."] },
  { key: "tribunais", label: "Petições, tribunais e certificados", prefixes: ["petition.", "mni.", "pje.", "box.", "autos.", "certificate.", "court_credential.", "court_otp.", "court_connection.", "portal_access.", "sync_run.", "vault."] },
  { key: "assinaturas", label: "Assinaturas", prefixes: ["signature."] },
  { key: "financeiro", label: "Financeiro e plano", prefixes: ["finance.", "settlement.", "ledger.", "bpo.", "billing.", "credits.", "calculation.", "gift_code."] },
  { key: "atendimento", label: "WhatsApp e atendimento", prefixes: ["whatsapp.", "chat."] },
  { key: "portal", label: "Portal do cliente", prefixes: ["portal."] },
  { key: "cowork", label: "Cowork", prefixes: ["cowork."] },
  { key: "ia", label: "IA e assistentes", prefixes: ["ai.", "rute.", "copilot."] },
  { key: "integracoes", label: "Integrações e automações", prefixes: ["google.", "apikey.", "webhook.", "legalmail.", "import.", "workflow.", "push."] },
  { key: "plataforma", label: "Plataforma e suporte", prefixes: ["platform.", "health_alert.", "feedback."] },
] as const;

const ACTIONS: Record<string, string> = {
  "auth.login": "Entrou no sistema",
  "auth.logout": "Saiu do sistema",
  "auth.register": "Criou a conta",
  "auth.email_verified": "Confirmou o e-mail",
  "auth.account_locked": "Conta bloqueada por tentativas",
  "auth.password_change": "Trocou a senha",
  "auth.password_reset": "Redefiniu a senha",
  "auth.password_reset_requested": "Pediu nova senha",
  "auth.mfa_enabled": "Ativou o código no celular",
  "auth.mfa_disabled": "Desativou o código no celular",
  "auth.mfa_challenge": "Pediu o código no celular",
  "auth.mfa_verify": "Informou o código no celular",
  "auth.session_revoked": "Encerrou uma sessão",
  "auth.sessions_revoked_others": "Encerrou as outras sessões",
  "user.profile_update": "Alterou o próprio perfil",
  "invitation.create": "Enviou um convite",
  "invitation.accept": "Aceitou um convite",
  "invitation.revoke": "Cancelou um convite",
  "member.remove": "Removeu uma pessoa da equipe",
  "member.role_change": "Trocou o perfil de uma pessoa",
  "member.handoff": "Passou o trabalho de uma pessoa para outra",
  "organization.create": "Criou o escritório",
  "organization.update": "Alterou os dados do escritório",
  "org.security_settings": "Alterou a segurança do escritório",
  "org.session_revoked": "Encerrou a sessão de alguém",
  "client.create": "Cadastrou um cliente",
  "client.update": "Alterou um cliente",
  "client.delete": "Excluiu um cliente",
  "case.create": "Cadastrou um processo",
  "case.update": "Alterou um processo",
  "case.delete": "Excluiu um processo",
  "case.status_change": "Mudou a situação de um processo",
  "deadline.create": "Criou um prazo",
  "deadline.update": "Alterou um prazo",
  "deadline.reopen": "Reabriu um prazo",
  "agenda.create": "Criou um compromisso",
  "agenda.update": "Alterou um compromisso",
  "agenda.delete": "Excluiu um compromisso",
  "task.create": "Criou uma tarefa",
  "task.update": "Alterou uma tarefa",
  "task.status": "Mudou a situação de uma tarefa",
  "task.delete": "Excluiu uma tarefa",
  "task.comment": "Comentou uma tarefa",
  "document.upload": "Enviou um documento",
  "document.download": "Baixou um documento",
  "document.update": "Alterou um documento",
  "document.delete": "Excluiu um documento",
  "document.version": "Enviou nova versão de um documento",
  "apikey.create": "Criou uma chave de acesso",
  "apikey.revoke": "Cancelou uma chave de acesso",
  "webhook.create": "Cadastrou um aviso para outro sistema",
  "webhook.delete": "Excluiu um aviso para outro sistema",
  "google.connect": "Conectou o Google",
  "google.disconnect": "Desconectou o Google",
  "certificate.upload": "Enviou um certificado digital",
  "certificate.use": "Usou um certificado digital",
  "certificate.revoke": "Revogou um certificado digital",
  "finance.entry_create": "Criou um lançamento",
  "finance.acerto_create": "Registrou um acerto de alvará",
  "finance.acerto_transfer": "Registrou o repasse de um acerto",
  "finance.money_hunt_ignore": "Ignorou um item do dinheiro parado",
  "finance.money_hunt_restore": "Voltou um item para o dinheiro parado",
  "settlement.create": "Registrou um acordo para vigiar",
  "settlement.cancel": "Encerrou a vigilância de um acordo",
  "settlement.installment_paid": "Deu baixa em parcela de acordo",
  "settlement.installment_reopen": "Desfez a baixa de parcela de acordo",
  "whatsapp.document_held": "Envio de arquivo segurado: CPF de outro cliente",
  "whatsapp.document_override": "Liberou o envio de arquivo com CPF de outro cliente",
  "finance.entry_update": "Alterou um lançamento",
  "finance.entry_cancel": "Cancelou um lançamento",
  "finance.payment_register": "Registrou um pagamento",
  "finance.payment_reverse": "Estornou um pagamento",
  "vault.reveal": "Viu uma senha guardada",
  "vault.reveal_denied": "Tentou ver uma senha guardada",
  "court_otp.reveal": "Viu um código de tribunal",
  "export.list": "Exportou uma lista",
  "report.export": "Exportou um relatório",
};

const VERBS: Record<string, string> = {
  create: "Criou", add: "Incluiu", save: "Salvou", saved: "Salvou", set: "Definiu", update: "Alterou", edit: "Alterou", settings: "Configurou", config: "Configurou",
  delete: "Excluiu", remove: "Removeu", revoke: "Cancelou", cancel: "Cancelou", send: "Enviou", sent: "Enviou", upload: "Enviou", download: "Baixou", export: "Exportou", import: "Importou",
  approve: "Aprovou", reject: "Recusou", connect: "Conectou", disconnect: "Desconectou", sync: "Sincronizou", synced: "Sincronizou", test: "Testou", view: "Consultou",
  reopen: "Reabriu", archive: "Arquivou", assign: "Atribuiu", link: "Vinculou", unlink: "Desvinculou",
};

export function auditSubject(action: string): string {
  return AUDIT_SUBJECTS.find((s) => s.prefixes.some((p) => action.startsWith(p)))?.label ?? "Outros";
}

/** Frase para a tela. Ação sem frase própria vira "verbo · assunto". */
export function describeAudit(action: string): string {
  const known = ACTIONS[action];
  if (known) return known;
  const words = action.split(/[._]/).slice(1).reverse();
  const verb = words.map((w) => VERBS[w]).find(Boolean) ?? "Ação registrada";
  return `${verb} · ${auditSubject(action)}`;
}

export const AUDIT_RESULT: Record<string, string> = { SUCCESS: "Deu certo", DENIED: "Negado", FAILURE: "Falhou" };
