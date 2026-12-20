BEGIN;
SET LOCAL ROLE catalog_migration;
LOCK TABLE alerts.watch IN SHARE ROW EXCLUSIVE MODE;

-- Each pair of receipts describes the same notice across all offer conditions.
CREATE OR REPLACE VIEW alerts.documents AS
    SELECT DISTINCT v.id, m.source AS maker, s.source AS merchant, m.grant_version AS maker_version,
        s.grant_version AS merchant_version, a.topic, a.digest AS maker_digest, b.digest AS merchant_digest,
        jsonb_build_object('Market',f.market,'ShipTo',f.ship_to,'Currency',f.currency) AS destination,
        least(a.expires_at,b.expires_at,f.expires_at,g.expires_at,
            f.checked_at+interval '2 days',g.checked_at+interval '2 days') AS until_at
    FROM projection.verified v JOIN projection.live_claim m USING(id,variant,mpn)
    JOIN projection.live_claim s USING(id,variant,mpn)
    JOIN ingestion.authorized f ON f.source=s.source JOIN ingestion.authorized g ON g.source=m.source
    JOIN alerts.receipt a ON a.source=m.source AND a.variant_id=v.id AND a.grant_version=m.grant_version
        AND a.feed_digest=m.digest
    JOIN alerts.receipt b ON b.source=s.source AND b.variant_id=v.id AND b.grant_version=s.grant_version
        AND b.feed_digest=s.digest AND b.topic=a.topic
    WHERE m.manufacturer AND NOT s.manufacturer AND m.root_key<>s.root_key AND m.origin<>s.origin
        AND m.digest<>s.digest AND (m.allowed & 8)=8 AND (s.allowed & 8)=8;

CREATE OR REPLACE FUNCTION rights.current_claims(product text,target jsonb DEFAULT NULL)
RETURNS TABLE(variant_id text, topic text, value jsonb, unit text, evidence jsonb, risk text,
    observed_at timestamptz,valid_until timestamptz,publication bigint,policy bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH catalog AS MATERIALIZED (
    SELECT * FROM rights.product_claims(product,target)
), identity AS (
    SELECT * FROM catalog WHERE topic='identity'
), views AS MATERIALIZED (
    -- Follow the same selection, deduplication and disclosure rules as a local report.
    SELECT research.opinions(product,'local') AS doc FROM identity
), context AS (
    SELECT 'opinion-'||(g->>'topic') AS topic,
        (g-'references')||jsonb_build_object('truncated',doc->'truncated') AS value,
        g->'references' AS evidence,'subjective' AS risk,(g->>'earliest')::timestamptz AS seen,
        (SELECT min((r->>'expiresAt')::timestamptz) FROM jsonb_array_elements(g->'references') r) AS expiry
    FROM views CROSS JOIN LATERAL jsonb_array_elements(doc->'groups') g
    UNION ALL
    SELECT DISTINCT 'notice-'||n.topic,jsonb_build_object('Ticket',n.id,'Destination',d.destination,
        'StartsAt',n.starts_at,'EndsAt',n.ends_at),
        jsonb_build_array(
            jsonb_build_object('Source',n.maker,'SourceVersion',n.maker_version,'Digest',encode(n.maker_digest,'hex'),
                'Root',m.root_key,'Allowed',m.allowed),
            jsonb_build_object('Source',n.merchant,'SourceVersion',n.merchant_version,'Digest',encode(n.merchant_digest,'hex'),
                'Root',s.root_key,'Allowed',s.allowed)),
        'high',NULL::timestamptz,least(n.ends_at,d.until_at)
    FROM alerts.notice n JOIN alerts.documents d ON d.id=n.variant_id AND d.maker=n.maker AND d.merchant=n.merchant
        AND d.maker_version=n.maker_version AND d.merchant_version=n.merchant_version
        AND d.topic=n.topic AND d.maker_digest=n.maker_digest AND d.merchant_digest=n.merchant_digest
    JOIN projection.live_claim m ON m.source=n.maker AND m.id=n.variant_id
    JOIN projection.live_claim s ON s.source=n.merchant AND s.id=n.variant_id
    WHERE n.variant_id=product AND d.destination=target
        AND n.starts_at<=statement_timestamp() AND least(n.ends_at,d.until_at)>statement_timestamp()
)
SELECT * FROM catalog
UNION ALL
SELECT product,c.topic,c.value,NULL::text,c.evidence,c.risk,c.seen,least(c.expiry,i.valid_until),
    i.publication,i.policy
FROM context c CROSS JOIN identity i
$$;

-- Keep the price, condition and destination link from the very same listing.
CREATE OR REPLACE FUNCTION research.catalog_shortlist(request jsonb, route text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
    WITH parameters AS (
        SELECT CASE WHEN jsonb_typeof(request->'destination')='object' THEN
                jsonb_build_object('Market',request#>>'{destination,market}',
                    'ShipTo',request#>>'{destination,shipTo}','Currency',request#>>'{destination,currency}') END AS dest,
            (request->>'maximum')::numeric AS cap,
            CASE WHEN jsonb_array_length(request->'variantIds')>0 THEN
                ARRAY(SELECT jsonb_array_elements_text(request->'variantIds')) END AS selected,
            (request->'topics') ? 'wireless' AS wireless,
            (SELECT r->>'value' FROM jsonb_array_elements(request->'preferences') r
                WHERE r->>'field'='form' AND r->>'importance'='must') AS required_form,
            -- Read, store, commercial use, display, search and summarization.
            CASE WHEN route='local' THEN 485 ELSE 1509 END AS mask
    ), identities AS (
        SELECT id,body AS variant FROM projection.variant WHERE route='local'
        UNION ALL
        SELECT v.id,v.variant FROM projection.verified v CROSS JOIN parameters p
        WHERE EXISTS (
            SELECT FROM projection.live_claim m JOIN projection.live_claim b USING(id,variant,mpn)
            WHERE m.id=v.id AND m.manufacturer AND m.root_key<>b.root_key AND m.origin<>b.origin
                AND m.digest<>b.digest AND (m.allowed & p.mask)=p.mask AND (b.allowed & p.mask)=p.mask)
    ), best AS (
        SELECT DISTINCT ON (q.id) q.id,q.total,jsonb_build_object(
            'source',q.source,'total',q.total,'condition',coalesce(q.quote->>'Condition','unknown'),
            'url',q.quote->>'Url','destination',request->'destination','observedAt',q.seen,
            'validUntil',least(q.expires,q.seen+interval '30 minutes')) AS offer
        FROM parameters p CROSS JOIN LATERAL projection.priced_quotes(p.dest,p.mask,p.selected) q
        WHERE p.dest IS NOT NULL AND q.stock>0 AND q.total IS NOT NULL AND q.seen<=statement_timestamp()
        ORDER BY q.id,q.total,q.source,q.seen DESC,q.quote->>'Condition',q.quote->>'Url'
    ), pool AS MATERIALIZED (
        SELECT v.id,v.variant,b.total,b.offer
        FROM identities v CROSS JOIN parameters p LEFT JOIN best b ON b.id=v.id
        WHERE route IN ('local','openrouter') AND (p.selected IS NULL OR v.id=ANY(p.selected))
            AND (NOT p.wireless OR v.variant->>'Form'='wireless-in-ear')
            -- Named products still need an explanation and evidence for each exclusion.
            AND (p.selected IS NOT NULL OR p.required_form IS NULL OR v.variant->>'Form'=p.required_form)
            AND (p.cap IS NULL OR b.total<=p.cap)
        ORDER BY b.total,v.id LIMIT CASE WHEN request ? 'preferences' THEN NULL ELSE 40 END
    ), needs AS (
        SELECT array_agg(r->>'field') AS fields,
            bool_or(r->>'field' NOT IN ('form','weight','driver','enclosure')) AS subjective
        FROM jsonb_array_elements(request->'preferences') r
    ), batches AS (
        -- Keep the verification window small without splitting the proofs for a product.
        SELECT array_agg(id) AS ids FROM (
            SELECT a.id,(row_number() OVER (ORDER BY a.id)-1)/64 AS batch
            FROM pool a CROSS JOIN needs n
            WHERE n.fields && ARRAY['weight','driver','enclosure'] AND EXISTS (
                SELECT FROM projection.evidence_head e WHERE e.id=a.id AND e.field=ANY(n.fields))
        ) w GROUP BY batch
    ), physical AS (
        SELECT doc#>>'{Variant,Id}' AS id,jsonb_object_agg(doc#>>'{Value,Kind}',doc->'Value') AS values
        FROM parameters p CROSS JOIN needs n CROSS JOIN batches b
        CROSS JOIN LATERAL projection.verified_fields(b.ids,p.mask) doc
        WHERE doc#>>'{Value,Kind}'=ANY(n.fields)
        GROUP BY doc#>>'{Variant,Id}'
    ), reviewed AS (
        SELECT DISTINCT o.id FROM projection.current_opinion o CROSS JOIN parameters p CROSS JOIN needs n
        WHERE n.subjective AND o.topic=ANY(n.fields) AND (p.selected IS NULL OR o.id=ANY(p.selected))
            AND o.reviewed_at IS NOT NULL AND (o.allowed & p.mask)=p.mask
    ), defaults AS MATERIALIZED (
        -- With no relevant evidence, products of the same form have identical outcomes.
        SELECT form,research.fit(request->'preferences',form,'{}',NULL) AS fit
        FROM (SELECT DISTINCT variant->>'Form' AS form FROM pool WHERE request ? 'preferences') forms
    ), evaluated AS MATERIALIZED (
        SELECT a.*,CASE WHEN f.id IS NULL AND r.id IS NULL THEN d.fit
            ELSE research.fit(request->'preferences',a.variant->>'Form',coalesce(f.values,'{}'),
                CASE WHEN r.id IS NOT NULL THEN research.opinions(a.id,route) END) END AS fit
        FROM pool a LEFT JOIN physical f USING(id) LEFT JOIN reviewed r USING(id)
            LEFT JOIN defaults d ON d.form=a.variant->>'Form'
    ), eligible AS MATERIALIZED (
        SELECT *, (fit->>'matches')::integer AS score FROM evaluated
        WHERE fit IS NULL OR (fit->>'eligible')::boolean
        ORDER BY score DESC,total,id LIMIT 40
    ), rejected AS (
        -- Only named exclusions appear in the report. Bind them to the evidence even if the verdict survives a withdrawal.
        SELECT e.id, e.fit->'results' AS results, research.proof(jsonb_build_object(
            'identity',e.variant,
            'fields',CASE WHEN n.fields && ARRAY['weight','driver','enclosure'] THEN (
                SELECT jsonb_agg(doc ORDER BY doc#>>'{Value,Kind}')
                FROM projection.verified_fields(ARRAY[e.id],p.mask) doc WHERE doc#>>'{Value,Kind}'=ANY(n.fields)) END,
            'reviews',CASE WHEN n.subjective THEN research.opinions(e.id,route) END)) AS proof
        FROM evaluated e CROSS JOIN needs n CROSS JOIN parameters p
        WHERE (request->'variantIds') ? e.id AND NOT (e.fit->>'eligible')::boolean
    ), claims AS (
        -- Only permitted documents for the requested or shortlisted identities affect a new report.
        SELECT research.proof(jsonb_agg(jsonb_build_array(c.id,c.mpn,c.source,c.grant_version,
            c.root_key,c.origin,c.manufacturer,c.digest) ORDER BY c.id,c.source)) AS proof
        FROM projection.live_claim c CROSS JOIN parameters p
        WHERE (c.allowed & p.mask)=p.mask
            AND (c.id=ANY(ARRAY(SELECT id FROM eligible)) OR c.id=ANY(p.selected))
            AND NOT EXISTS (SELECT FROM projection.variant v WHERE v.id=c.id)
            AND EXISTS (SELECT FROM projection.live_claim b WHERE b.id=c.id AND b.variant=c.variant
                AND b.mpn=c.mpn AND (c.manufacturer OR b.manufacturer) AND (b.allowed & p.mask)=p.mask
                AND b.root_key<>c.root_key AND b.origin<>c.origin AND b.digest<>c.digest)
    ), facts AS (
        SELECT doc#>>'{Variant,Id}' AS id, jsonb_agg(jsonb_build_object(
            'kind',doc#>>'{Value,Kind}','unit',doc#>>'{Value,Unit}','number',doc#>'{Value,Number}',
            'label',doc#>'{Value,Label}','revision',doc#>>'{Value,Revision}',
            'proofs',(SELECT jsonb_agg(jsonb_build_object('source',e->>'Source','url',e->>'Url',
                'observedAt',e->>'ObservedAt','expiresAt',e->>'ExpiresAt','digest',e->>'Digest')
                ORDER BY e->>'Source') FROM jsonb_array_elements(doc->'Proofs') e))
            ORDER BY doc#>>'{Value,Kind}') AS items
        FROM parameters p CROSS JOIN LATERAL projection.verified_fields(ARRAY(SELECT id FROM eligible),p.mask) doc
        WHERE doc#>>'{Value,Kind}' IN ('weight','driver','enclosure','sensitivity','impedance')
            AND ((request->'topics') ? (doc#>>'{Value,Kind}') OR
                doc#>>'{Value,Kind}'=ANY(SELECT r->>'field' FROM jsonb_array_elements(request->'preferences') r))
        GROUP BY doc#>>'{Variant,Id}'
    )
    SELECT jsonb_build_object(
        'missing',EXISTS(SELECT FROM jsonb_array_elements_text(request->'variantIds') wanted(id)
            WHERE NOT EXISTS(SELECT FROM read_model.variant_ids v WHERE v.id=wanted.id)),
        'variants',coalesce(jsonb_agg(jsonb_build_object('id',e.id,'brand',e.variant->>'Brand',
            'model',e.variant->>'Model','form',e.variant->>'Form') ORDER BY e.score DESC,e.total,e.id),'[]'),
        'support',coalesce(jsonb_object_agg(e.id,jsonb_build_object('offer',e.offer,
            'facts',coalesce(f.items,'[]')) ||
            CASE WHEN e.fit IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('fit',e.fit->'results') END ||
            CASE WHEN request->'deep' IS DISTINCT FROM 'true'::jsonb AND (SELECT subjective FROM needs)
                THEN jsonb_build_object('opinions',research.opinions(e.id,route)) ELSE '{}'::jsonb END),'{}'))
        || CASE WHEN request ? 'preferences' THEN jsonb_build_object('rejected',coalesce((
            SELECT jsonb_object_agg(id,jsonb_build_object('results',results,'proof',proof)) FROM rejected),'{}'))
            ELSE '{}'::jsonb END
        || CASE WHEN request->>'identityProof'='1' THEN jsonb_build_object('identityProof',(SELECT proof FROM claims))
            ELSE '{}'::jsonb END
    FROM eligible e LEFT JOIN facts f USING(id)
$$;

-- A price change within a listing need not rearm an alert. A different listing must.
CREATE OR REPLACE FUNCTION alerts.observe(w alerts.watch)
RETURNS TABLE(hit boolean, evidence bytea, details jsonb, starts_at timestamptz, notice_id uuid, pause boolean)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF alerts.identity_key(w.variant_id,w.alternative) IS DISTINCT FROM w.identity_key THEN
        RETURN QUERY SELECT false,NULL::bytea,NULL::jsonb,NULL::timestamptz,NULL::uuid,true;
        RETURN;
    END IF;
    IF w.topic IN ('price','restock','alternative') THEN
        RETURN QUERY
        WITH offers AS MATERIALIZED (
            SELECT p.*,a.version,coalesce(p.quote->>'Condition','unknown') AS state_key,
                p.quote->>'Url' AS url FROM projection.priced_quotes(w.destination,233,
                ARRAY[w.variant_id,w.alternative]) p JOIN rights.source a USING(source)
            WHERE p.seen<=clock_timestamp() AND p.seen>clock_timestamp()-interval '30 minutes'
                AND p.expires>clock_timestamp() AND (w.seller IS NULL OR p.source=w.seller)
        ), best AS (
            SELECT DISTINCT ON (id) * FROM offers WHERE stock>0 AND total IS NOT NULL
            ORDER BY id,total,source,seen DESC,quote->>'Condition',url
        )
        SELECT CASE WHEN b.id IS NULL THEN
                CASE WHEN EXISTS(SELECT FROM offers WHERE id=w.variant_id AND stock=0)
                    AND NOT EXISTS(SELECT FROM offers WHERE id=w.variant_id AND stock IS DISTINCT FROM 0)
                    THEN false END
            WHEN w.topic='price' THEN b.total<=w.maximum
            WHEN w.topic='restock' THEN true
            ELSE alt.total<b.total END,
            sha256(convert_to(jsonb_build_array(b.source,b.version,b.state_key,b.url,
                alt.source,alt.version,alt.state_key,alt.url)::text,'UTF8')),
            jsonb_build_object('source',b.source,'total',b.total,'observedAt',b.seen,
                'condition',b.state_key,'url',b.url,
                'alternativeCondition',alt.state_key,'alternativeUrl',alt.url,
                'alternativeSource',alt.source,'alternativeTotal',alt.total),NULL::timestamptz,NULL::uuid,false
        FROM (SELECT 1) seed LEFT JOIN best b ON b.id=w.variant_id LEFT JOIN best alt ON alt.id=w.alternative;
    ELSE
        RETURN QUERY
        SELECT true,sha256(uuid_send(n.id)),jsonb_build_object('maker',n.maker,'source',n.merchant,
            'startsAt',n.starts_at,'endsAt',n.ends_at),n.starts_at,n.id,false
        FROM alerts.notice n JOIN alerts.documents d ON d.id=n.variant_id AND d.maker=n.maker AND d.merchant=n.merchant
            AND d.maker_version=n.maker_version AND d.merchant_version=n.merchant_version
            AND d.topic=n.topic AND d.maker_digest=n.maker_digest AND d.merchant_digest=n.merchant_digest
        WHERE n.variant_id=w.variant_id AND n.topic=w.topic AND d.destination=w.destination
            AND (w.seller IS NULL OR n.merchant=w.seller) AND d.until_at>clock_timestamp()
            AND n.starts_at<=clock_timestamp() AND n.ends_at>clock_timestamp()
        ORDER BY n.starts_at DESC,n.id DESC LIMIT 1;
    END IF;
END $$;

-- The old key identified a seller and grant, but did not identify a listing.
-- Only carry a read receipt across a unique, still eligible match at that grant.
WITH proven AS MATERIALIZED (
    SELECT w.id, o.evidence
    FROM alerts.watch w CROSS JOIN LATERAL alerts.observe(w) o
    JOIN rights.source s ON s.source=o.details->>'source'
    LEFT JOIN rights.source a ON a.source=o.details->>'alternativeSource'
    WHERE w.event_id IS NOT NULL AND w.active AND w.topic IN ('price','alternative','restock')
        AND o.hit AND w.match_key=sha256(convert_to(
            jsonb_build_array(s.source,s.version,a.source,a.version)::text,'UTF8'))
        AND NOT EXISTS (
            SELECT FROM projection.priced_quotes(w.destination,233,ARRAY[w.variant_id,w.alternative]) p
            WHERE (p.id=w.variant_id AND p.source=s.source) OR (p.id=w.alternative AND p.source=a.source)
            -- A pre-043 event cannot prove a later, explicitly graded listing.
            GROUP BY p.id HAVING count(*)>1 OR max(p.seen)>w.occurred_at
                OR bool_or(p.quote->>'Condition' IS NOT NULL)
        )
        AND NOT EXISTS (
            SELECT FROM ingestion.authorized f JOIN projection.feed_receipt r
                ON (r.source,r.grant_version,r.revision)=(f.source,f.grant_version,f.published)
            WHERE f.source IN (s.source,a.source) AND r.decided_at>w.occurred_at
        )
)
UPDATE alerts.watch w SET match_key=p.evidence
FROM alerts.watch prior LEFT JOIN proven p ON p.id=prior.id
WHERE prior.id=w.id AND prior.event_id IS NOT NULL AND prior.active
    AND prior.topic IN ('price','alternative','restock');

-- An unproven old match stays hidden. Wait for a real transition or a new watch.
CREATE OR REPLACE FUNCTION alerts.process_next() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w alerts.watch%ROWTYPE; current_member uuid; expiry timestamptz;
    observation record; signal boolean;
BEGIN
    -- Match the account lock order used by revocation, erasure and watch edits.
    SELECT m.id,m.premium_until INTO current_member,expiry FROM alerts.watch a
        JOIN accounts.member m ON m.id=a.member_id
        WHERE a.next_at<=statement_timestamp() AND membership.entitled(m.premium_until,statement_timestamp())
        ORDER BY a.next_at,a.id LIMIT 1 FOR SHARE OF m SKIP LOCKED;
    IF NOT FOUND THEN RETURN 'idle'; END IF;
    SELECT * INTO w FROM alerts.watch WHERE member_id=current_member AND next_at<=statement_timestamp()
        ORDER BY next_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN 'idle'; END IF;
    PERFORM 1 FROM projection.checkpoint FOR SHARE;
    SELECT * INTO observation FROM alerts.observe(w);
    IF NOT membership.entitled(expiry,clock_timestamp()) THEN RETURN 'idle'; END IF;
    signal:=observation.hit IS TRUE AND CASE
        WHEN w.topic='restock' THEN w.active IS FALSE
        WHEN w.topic IN ('price','alternative') THEN
            w.active IS DISTINCT FROM true OR
            (w.match_key IS NOT NULL AND w.match_key IS DISTINCT FROM observation.evidence)
        ELSE w.latest_start IS NULL OR
            (observation.starts_at,observation.notice_id)>(w.latest_start,w.latest_notice) END;
    UPDATE alerts.watch SET next_at=CASE WHEN observation.pause THEN 'infinity'::timestamptz
            ELSE clock_timestamp()+interval '1 minute' END,
        active=CASE WHEN w.topic='restock' THEN observation.hit ELSE coalesce(observation.hit,w.active) END,
        latest_start=CASE WHEN signal THEN observation.starts_at ELSE w.latest_start END,
        latest_notice=CASE WHEN signal THEN observation.notice_id ELSE w.latest_notice END,
        event_id=CASE WHEN signal THEN gen_random_uuid() WHEN observation.hit IS FALSE THEN NULL ELSE w.event_id END,
        occurred_at=CASE WHEN signal THEN clock_timestamp() ELSE w.occurred_at END,
        match_key=CASE WHEN signal THEN observation.evidence ELSE w.match_key END,
        read_at=CASE WHEN signal THEN NULL ELSE w.read_at END
    WHERE id=w.id;
    RETURN CASE WHEN signal THEN 'notified' ELSE 'evaluated' END;
END $$;

COMMIT;
