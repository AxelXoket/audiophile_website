BEGIN;
SET LOCAL ROLE catalog_migration;

-- The price that a manufacturer lists on its own page. It is no offer. Only the two reads below return it, so it
-- reaches no total, order, filter, notice or budget. The reader decides when a price is too old to be shown. A page that
-- does not name the tax or the stock leaves that column empty. A maker that lists no price is recorded without one, with the
-- reason in the status. EU stands for all countries of the euro.
CREATE TABLE projection.list_price (
    id text NOT NULL REFERENCES projection.hardware,
    country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
    currency text CHECK (currency ~ '^[A-Z]{3}$'),
    amount numeric CHECK (amount>0 AND amount<10000000000 AND scale(amount)<=2),
    tax_included boolean,
    seller text NOT NULL CHECK (length(seller) BETWEEN 1 AND 100 AND seller ~ '[^[:space:]]' AND seller !~ '[[:cntrl:]<>]'),
    url text NOT NULL CHECK (length(url)<=512 AND url ~ '^https://[a-z0-9.-]+/[^[:space:][:cntrl:]<>"]*$'),
    seen date NOT NULL,
    status text CHECK (status IN ('available','out-of-stock','discontinued','unpublished')),
    CHECK (CASE WHEN amount IS NULL THEN currency IS NULL AND tax_included IS NULL AND coalesce(status,'') IN ('discontinued','unpublished')
        ELSE currency IS NOT NULL AND status IS DISTINCT FROM 'unpublished' END),
    PRIMARY KEY(id,country)
);

-- Replaces the whole list of a product. An empty list takes its prices down.
CREATE FUNCTION rights.set_list_prices(product text, prices jsonb) RETURNS void
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF jsonb_array_length(prices)>3 THEN RAISE EXCEPTION 'Too many list prices' USING ERRCODE='P1004'; END IF;
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    DELETE FROM projection.list_price WHERE id=product;
    INSERT INTO projection.list_price
        SELECT product,p.* FROM jsonb_to_recordset(prices) AS p("Country" text,"Currency" text,"Amount" numeric,
            "TaxIncluded" boolean,"Seller" text,"Url" text,"Seen" date,"Status" text);
    UPDATE projection.checkpoint SET refresh_version=refresh_version+1;
END $$;
GRANT EXECUTE ON FUNCTION rights.set_list_prices TO catalog_rights;

CREATE FUNCTION projection.list_prices(ids text[]) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT jsonb_build_object('ListPrices',coalesce(jsonb_object_agg(id,prices),'{}'::jsonb)) FROM (
        SELECT id,jsonb_agg(jsonb_build_object('Country',country,'Currency',currency,'Amount',amount,
            'TaxIncluded',tax_included,'Seller',seller,'Url',url,'Seen',seen,'Status',status) ORDER BY country) AS prices
        FROM projection.list_price WHERE id=ANY(ids) GROUP BY id
    ) listed
$$;

ALTER FUNCTION read_model.detail(text[],jsonb) RENAME TO opinion_detail;
REVOKE EXECUTE ON FUNCTION read_model.opinion_detail FROM catalog_reader;
CREATE FUNCTION read_model.detail(ids text[], target jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT read_model.opinion_detail(ids,target) || projection.list_prices(ids)
$$;

ALTER FUNCTION read_model.browse(jsonb,jsonb) RENAME TO connection_page;
REVOKE EXECUTE ON FUNCTION read_model.connection_page FROM catalog_reader;
CREATE FUNCTION read_model.browse(req jsonb, target jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    WITH page AS MATERIALIZED (SELECT read_model.connection_page(req,target) AS body)
    SELECT body || projection.list_prices(ARRAY(SELECT jsonb_array_elements_text(body#>'{Window,Ids}'))) FROM page
$$;
GRANT EXECUTE ON FUNCTION read_model.detail,read_model.browse TO catalog_reader;

COMMIT;
