-- Rollback for 0123_collector_jobs.sql
-- Run ONLY after stopping vertex-collector-worker, reverting tick drop-ins to legacy HTTP mode,
-- and rolling back vertex-web so no running consumer queries collector_jobs.
DROP TABLE IF EXISTS "collector_jobs";
