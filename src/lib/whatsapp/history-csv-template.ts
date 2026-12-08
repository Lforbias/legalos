/** Partes da importação de histórico por CSV que também servem ao navegador (sem dependências do servidor). */
export const HISTORY_CSV_MAX_BYTES = 10 * 1024 * 1024;

export const HISTORY_CSV_TEMPLATE = [
  "telefone;nome;data;direcao;mensagem",
  '11987654321;Maria Souza;05/11/2025 09:12;recebida;"Bom dia, doutora. Recebi a carta do INSS."',
  "11987654321;Maria Souza;05/11/2025 09:20;enviada;Bom dia, Maria! Pode me mandar uma foto da carta?",
].join("\r\n");
