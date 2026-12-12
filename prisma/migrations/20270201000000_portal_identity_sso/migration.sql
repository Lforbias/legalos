-- Login nacional do PJe (SSO) guardado na credencial única: depois de entrar em um tribunal, os próximos reaproveitam a
-- sessão do SSO (só assinam o desafio do certificado, sem repetir o autenticador). Cookies cifrados; nunca vão para tela.
ALTER TABLE portal_identities ADD COLUMN sso_cookies_enc text;
ALTER TABLE portal_identities ADD COLUMN sso_expires_at timestamptz(3);
