-- O pedido pendente só oculta sozinho quando o item não teve pedido recusado e o teto diário não estourou.
ALTER TABLE audience_busca_removals ADD COLUMN hides boolean NOT NULL DEFAULT true;
