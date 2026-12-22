-- Run against an isolated, fully migrated PostgreSQL database. No row data is read.
WITH objects AS (
    SELECT c.oid, n.nspname AS namespace, c.relname AS relation, c.relkind,
           c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm')
)
SELECT jsonb_agg(jsonb_build_object(
    'schema', o.namespace, 'name', o.relation, 'kind', o.relkind,
    'rls', o.rls, 'forced', o.forced,
    'columns', (SELECT jsonb_agg(jsonb_build_object(
        'name', a.attname, 'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
        'required', a.attnotnull, 'default', pg_catalog.pg_get_expr(d.adbin, a.attrelid),
        'identity', a.attidentity, 'generated', a.attgenerated) ORDER BY a.attnum)
      FROM pg_catalog.pg_attribute a
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = o.oid AND a.attnum > 0 AND NOT a.attisdropped),
    'constraints', (SELECT jsonb_object_agg(k.conname, pg_catalog.pg_get_constraintdef(k.oid))
      FROM pg_catalog.pg_constraint k WHERE k.conrelid = o.oid),
    'indexes', (SELECT jsonb_agg(pg_catalog.pg_get_indexdef(i.indexrelid) ORDER BY i.indexrelid::regclass::text)
      FROM pg_catalog.pg_index i WHERE i.indrelid = o.oid),
    'policies', (SELECT jsonb_agg(p.polname ORDER BY p.polname)
      FROM pg_catalog.pg_policy p WHERE p.polrelid = o.oid)
) ORDER BY o.namespace, o.relation)
FROM objects o;
