-- Admission counts all outstanding states under the admission advisory lock.
-- Keep historical terminal jobs outside that count's access path.
CREATE INDEX jobs_outstanding_admission ON jobs (id)
WHERE status IN ('queued','running','retry_wait');
