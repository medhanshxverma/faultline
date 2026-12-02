CREATE UNIQUE INDEX one_active_experiment ON experiments((true)) WHERE status IN ('paused','running');
ALTER TABLE experiments ADD COLUMN participants jsonb NOT NULL DEFAULT '[]';
ALTER TABLE experiments ADD COLUMN request_key text UNIQUE;
ALTER TABLE experiments ADD COLUMN environment jsonb NOT NULL DEFAULT '{}';
