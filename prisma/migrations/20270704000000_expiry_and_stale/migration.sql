-- Prazos da própria plataforma cadastrados pelo dono: só nome, tipo e data. Nunca o segredo.
CREATE TABLE platform_expiries (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL,
  expires_on date NOT NULL,
  warn_days integer NOT NULL DEFAULT 30,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);

-- Alerta de negócio parado: dias sem contato até destacar.
ALTER TABLE com_settings ADD COLUMN stale_days integer NOT NULL DEFAULT 7;
