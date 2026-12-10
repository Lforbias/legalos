-- Central Judicial: audiência/evento criado a partir de uma publicação guarda a publicação de origem (como prazo e tarefa).
ALTER TABLE agenda_events ADD COLUMN source_notice_id uuid;
CREATE INDEX agenda_events_source_notice_idx ON agenda_events (source_notice_id) WHERE source_notice_id IS NOT NULL;
