CREATE TABLE experiments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, config jsonb NOT NULL,
 source text NOT NULL, checksum text NOT NULL, code_version text NOT NULL,
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','paused','completed','cancelled')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
 offset_ms bigint NOT NULL DEFAULT 0, resumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cursor integer NOT NULL DEFAULT 0, rejected integer NOT NULL DEFAULT 0
);
CREATE TABLE workers (
 id text PRIMARY KEY, boot uuid NOT NULL, registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 heartbeat timestamptz NOT NULL DEFAULT clock_timestamp(), capacity int NOT NULL
);
CREATE TABLE jobs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text NOT NULL UNIQUE, hash text NOT NULL,
 experiment uuid REFERENCES experiments ON DELETE CASCADE, spec jsonb NOT NULL, priority int NOT NULL,
 status text NOT NULL CHECK(status IN ('queued','running','retry_wait','succeeded','dead_lettered','cancelled')),
 attempt int NOT NULL DEFAULT 0, worker text, expires timestamptz, available timestamptz NOT NULL DEFAULT clock_timestamp(),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reason text NOT NULL DEFAULT '', traceparent text NOT NULL DEFAULT '',
 CHECK ((status='running')=(expires IS NOT NULL))
);
CREATE INDEX jobs_ready ON jobs(available,priority DESC,id) WHERE status IN ('queued','retry_wait');
CREATE INDEX jobs_expiry ON jobs(expires) WHERE status='running';
CREATE INDEX jobs_run ON jobs(experiment,id);
CREATE TABLE attempts (
 job_id bigint REFERENCES jobs ON DELETE CASCADE, generation int NOT NULL, worker text NOT NULL, 
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), heartbeat timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires timestamptz NOT NULL, finished_at timestamptz, reason text, PRIMARY KEY(job_id,generation)
);
CREATE TABLE results (job_id bigint PRIMARY KEY REFERENCES jobs ON DELETE CASCADE, outcome text NOT NULL, committed_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, experiment uuid REFERENCES experiments ON DELETE CASCADE,
 job_id bigint REFERENCES jobs ON DELETE CASCADE, at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL, worker text, attempt int, detail text NOT NULL DEFAULT ''
);
CREATE INDEX events_run ON events(experiment,at,id);
CREATE INDEX events_job ON events(job_id,id);
CREATE FUNCTION record_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND NOT (
 (OLD.status IN ('queued','retry_wait') AND NEW.status IN ('running','cancelled')) OR
 (OLD.status='running' AND NEW.status IN ('succeeded','dead_lettered','retry_wait','cancelled'))
 ) THEN RAISE EXCEPTION 'invalid transition % -> %',OLD.status,NEW.status; END IF;
 INSERT INTO events(experiment,job_id,kind,worker,attempt,detail) VALUES(NEW.experiment,NEW.id,NEW.status,NEW.worker,NEW.attempt,NEW.reason);
 RETURN NEW;
END $$;
CREATE TRIGGER job_transition AFTER INSERT OR UPDATE OF status ON jobs FOR EACH ROW EXECUTE FUNCTION record_transition();
CREATE TABLE faults (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, experiment uuid NOT NULL REFERENCES experiments ON DELETE CASCADE,
 kind text NOT NULL, target text NOT NULL, duration_ms int NOT NULL, requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 applied_at timestamptz, ended_at timestamptz, error text
);
CREATE UNIQUE INDEX one_fault ON faults((true)) WHERE ended_at IS NULL;
