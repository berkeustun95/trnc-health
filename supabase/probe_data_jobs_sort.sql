-- Read-only: data_jobs display positions (sort) and which recent migration files the ledger records.
-- Why: 20261251 refused on 2026-12-01 because sort 27 was taken; pick a free position from the live table.
-- No user rows, no counts of users; job keys and file names only.
SELECT 'sort' AS kind, lpad(d.sort::text, 4, '0') AS k, d.key AS v
  FROM public.data_jobs d
UNION ALL
SELECT 'ledger', m.filename, left(m.checksum, 12)
  FROM public.schema_migrations_applied m
 WHERE m.filename >= '20261200'
UNION ALL
SELECT 'control', 'data_jobs rows', (SELECT count(*) FROM public.data_jobs)::text
UNION ALL
SELECT 'control', 'ledger rows >= 20261200', (SELECT count(*) FROM public.schema_migrations_applied WHERE filename >= '20261200')::text
UNION ALL
SELECT 'control', 'role bypasses RLS (false = an empty list may be RLS)',
       (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text
 ORDER BY 1, 2;
