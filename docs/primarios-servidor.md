# Primários no servidor

Fica em `https://SEU-DOMINIO/primarios`, com um botão pequeno em Meu Escritório. Só abre para quem está logado no
escritório configurado e o administra. Sem a configuração abaixo ele não existe para ninguém.

1. No LegalOS, em **Integrações** (a página principal, quadro "API do LegalOS — chaves de acesso"), crie uma chave com os três acessos MCP. A chave criada em Integrações › MCP não serve: ela não permite executar.
2. No servidor, em `/opt/legalos/.env.production`, acrescente:

       PRIMARIOS_ORG_ID=<id do escritório>
       PRIMARIOS_SEGREDO=<gerado com: openssl rand -hex 32>
       LEGALOS_MCP_SEND=1        # só se o Primários puder enviar e-mail e WhatsApp (sempre com aprovação)
       WHATSAPP_QR_ENABLED=1     # só para conectar número por QR-Code (não oficial, risco de banimento)
       LEGALOS_WHATSAPP_CALLS=1  # só para ligações marcadas (biblioteca não oficial e nova, mesmo risco)

3. Crie `/opt/legalos/.env.primarios` (permissão 600):

       PRIMARIOS_SEGREDO=<o mesmo de cima>
       LEGALOS_MCP_URL=http://app:3000/api/mcp
       LEGALOS_MCP_KEY=<a chave do passo 1>
       OPENAI_API_KEY=<chave da IA>
       OPENAI_CHAT_URL=<se for Gemini: o endereço compatível com OpenAI>
       OPENAI_MODEL=<modelo>

4. Publique (ou publique de novo) em Actions › Publicar no servidor. O script que roda numa publicação é o que já
   estava no servidor, então o Primários só sobe a partir da segunda publicação depois desta mudança.

O plano gratuito do Gemini pode usar o que recebe: com dados reais de clientes, use uma chave paga.
Os dados do Primários (fila, memórias, automações) ficam no volume `primarios`, que ainda NÃO entra no backup diário.
