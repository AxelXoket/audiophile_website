BEGIN;
SET LOCAL ROLE catalog_migration;

-- Allow interior dots in a public selection without widening path or key syntax.
CREATE OR REPLACE FUNCTION accounts.exportable_intent(j jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT CASE WHEN jsonb_typeof(j->'variantIds')='array' AND jsonb_typeof(j->'topics')='array'
        AND (NOT (j ? 'preferences') OR jsonb_typeof(j->'preferences')='array')
    THEN j->>'lang' IN ('tr','en')
        AND jsonb_array_length(j->'variantIds')<=5
        AND NOT EXISTS (SELECT FROM jsonb_array_elements(j->'variantIds') v
            WHERE jsonb_typeof(v)<>'string' OR v#>>'{}' !~ '^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$')
        AND jsonb_array_length(j->'variantIds')=(SELECT count(DISTINCT v) FROM jsonb_array_elements(j->'variantIds') v)
        AND jsonb_array_length(j->'topics')=(SELECT count(DISTINCT t) FROM jsonb_array_elements_text(j->'topics') t
            WHERE t IN ('bass','vocals','treble','comfort','isolation','wireless','weight','driver',
                'enclosure','impedance','sensitivity','price','measurement','compare'))
        AND CASE coalesce(jsonb_typeof(j->'maximum'),'null')
            WHEN 'null' THEN true
            WHEN 'number' THEN (j->>'maximum')::numeric>0 AND (j->>'maximum')::numeric<=100000000
                AND jsonb_typeof(j->'destination')='object'
            ELSE false END
        AND (coalesce(jsonb_typeof(j->'destination'),'null')='null' OR (
            jsonb_typeof(j->'destination')='object'
            AND j#>>'{destination,market}' ~ '^[A-Z]{2}$'
            AND j#>>'{destination,shipTo}' ~ '^[A-Z]{2}$'
            AND j#>>'{destination,currency}' ~ '^[A-Z]{3}$'))
        AND coalesce(jsonb_array_length(j->'preferences'),0)=(
            SELECT count(DISTINCT p->>'field') FROM jsonb_array_elements(j->'preferences') p
            WHERE accounts.exportable_preference(p))
    ELSE false END
$$;

COMMIT;
