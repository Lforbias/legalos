-- Processo "vinculado ao tribunal": quando desligado, os robôs deixam de buscar andamentos dele (as intimações continuam).
ALTER TABLE cases ADD COLUMN court_monitoring boolean NOT NULL DEFAULT true;
-- Etiquetas livres em cada andamento da linha do tempo.
ALTER TABLE case_events ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
