BEGIN;
SET LOCAL ROLE catalog_migration;

-- Keep directory results and feed deadline ties in the same market order.
CREATE OR REPLACE FUNCTION ingestion.market_rank(country text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT coalesce(array_position(ARRAY[
        'TR','DE','GB','NL','ES','IT','SG','ZA','US','BR','CA','AU'
    ], country), 2147483647)
$$;

COMMIT;
