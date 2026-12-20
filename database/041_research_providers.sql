BEGIN;
SET LOCAL ROLE catalog_migration;

-- The existing provider remains the default for older clients and assistant messages.
-- Extra workers are opt-in for deep research only. They share the same spending limits.
ALTER TABLE billing.policy ADD COLUMN research_providers text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(research_providers)<=5 AND coalesce(array_ndims(research_providers),1)=1
        AND research_providers <@ ARRAY['openrouter','claude','openai','gemini','deepseek']);

CREATE FUNCTION research.routes(p billing.policy) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
    SELECT ARRAY(SELECT DISTINCT value FROM unnest(array_append(p.research_providers,p.provider)) value
        WHERE value<>'local' ORDER BY value)
$$;

CREATE OR REPLACE FUNCTION research.disable_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM research.stop(j.id,'Cancelled') FROM research.job j
        WHERE j.state IN ('Queued','Running') AND (TG_OP='DELETE' OR
            (j.provider<>NEW.provider AND (j.operation<>'research' OR NOT j.provider=ANY(NEW.research_providers))))
        ORDER BY j.id;
    RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER retire_route AFTER DELETE OR UPDATE OF provider,research_providers ON billing.policy
    FOR EACH ROW EXECUTE FUNCTION research.disable_route();

-- Direct providers require the same transfer rights as the existing external route.
-- Map evidence permissions only. Actual job routing and web search stay separate.
ALTER FUNCTION research.shortlist(jsonb,text) RENAME TO scoped_shortlist;
CREATE FUNCTION research.shortlist(request jsonb,route text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT research.scoped_shortlist(request,CASE WHEN route IN ('claude','openai','gemini','deepseek')
        THEN 'openrouter' ELSE route END)
$$;

ALTER FUNCTION research.reassess(research.job) RENAME TO scoped_reassessment;
CREATE FUNCTION research.reassess(item research.job) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF item.provider IN ('claude','openai','gemini','deepseek') THEN item.provider:='openrouter'; END IF;
    RETURN research.scoped_reassessment(item);
END $$;

CREATE OR REPLACE FUNCTION research.reserve(token bytea, action text, k bytea, body_hash bytea, request jsonb)
RETURNS TABLE(code integer, task uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid; existing research.job%ROWTYPE; limits billing.policy%ROWTYPE;
    now_at timestamptz; amount bigint; used_today numeric; used_month numeric; active integer; selected_route text;
BEGIN
    uid:=accounts.premium_member(token,true);
    IF uid IS NULL THEN RETURN QUERY SELECT 403,NULL::uuid; RETURN; END IF;
    SELECT * INTO existing FROM research.job WHERE member_id=uid AND operation=action AND request_key=k;
    IF FOUND THEN
        IF existing.fingerprint=body_hash THEN RETURN QUERY SELECT 200,existing.id;
        ELSE RETURN QUERY SELECT 409,NULL::uuid; END IF;
        RETURN;
    END IF;
    IF EXISTS (SELECT FROM research.removed
        WHERE member_id=uid AND key_hash=research.removal_key(action,k)) THEN
        RETURN QUERY SELECT 409,NULL::uuid; RETURN;
    END IF;
    SELECT * INTO limits FROM billing.policy FOR SHARE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT CASE WHEN request ? 'provider' OR request ? 'confirmation' THEN 409 ELSE 503 END,NULL::uuid;
        RETURN;
    END IF;
    IF accounts.premium_member(token,true) IS NULL THEN RETURN QUERY SELECT 403,NULL::uuid; RETURN; END IF;
    selected_route:=limits.provider;
    IF request ? 'provider' THEN
        selected_route:=request->>'provider';
        IF action<>'research' OR jsonb_typeof(request->'provider')<>'string' OR request ? 'preferences'
            OR selected_route NOT IN ('openrouter','claude','openai','gemini','deepseek') THEN
            RETURN QUERY SELECT 422,NULL::uuid; RETURN;
        END IF;
        IF NOT selected_route=ANY(research.routes(limits)) THEN
            RETURN QUERY SELECT 409,NULL::uuid; RETURN;
        END IF;
    END IF;
    amount:=CASE WHEN action='assistant' THEN limits.assistant ELSE limits.research END;
    -- Check the displayed terms under the same policy lock as the actual reservation.
    IF request ? 'confirmation' THEN
        IF request->'confirmation' IS DISTINCT FROM
            jsonb_build_object('route',selected_route,'ceilingMicros',amount)
            OR (request ? 'preferences' AND selected_route<>'local') THEN
            RETURN QUERY SELECT 409,NULL::uuid; RETURN;
        END IF;
        request:=request-'confirmation';
    ELSIF request ? 'preferences' AND selected_route<>'local' THEN
        RETURN QUERY SELECT 503,NULL::uuid; RETURN;
    END IF;
    IF jsonb_typeof(request->'variantIds') IS DISTINCT FROM 'array' OR EXISTS (
        SELECT FROM jsonb_array_elements_text(request->'variantIds') AS selected(id)
        WHERE NOT EXISTS (SELECT FROM read_model.variant_ids v WHERE v.id=selected.id)
    ) THEN RETURN QUERY SELECT 422,NULL::uuid; RETURN; END IF;
    now_at:=clock_timestamp();
    SELECT today,month,in_progress INTO used_today,used_month,active FROM research.usage_for(uid,now_at);
    IF active>=limits.concurrency OR used_today+amount>limits.daily OR used_month+amount>limits.monthly THEN
        RETURN QUERY SELECT 429,NULL::uuid; RETURN;
    END IF;
    INSERT INTO research.job(member_id,operation,request_key,fingerprint,intent,provider,created_at)
        VALUES(uid,action,k,body_hash,request,selected_route,now_at) RETURNING id INTO task;
    INSERT INTO billing.reservation(job_id,ceiling) VALUES(task,amount);
    code:=202;
    RETURN NEXT;
END $$;

-- Reservation now checks the effective route for private rules. Preserve chat expiry and prior receipts.
CREATE OR REPLACE FUNCTION research.submit(token bytea, action text, k bytea, body_hash bytea, request jsonb)
RETURNS TABLE(code integer, task uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    SELECT s.code,s.task INTO code,task
        FROM research.reserve(token,action,k,body_hash,request || '{"identityProof":1}'::jsonb) s;
    IF action='assistant' AND code=202 THEN
        UPDATE research.job j SET temporary_until=j.created_at+interval '24 hours'
            FROM accounts.member m WHERE j.id=task AND j.member_id=m.id AND NOT m.save_chats;
    ELSIF action='assistant' AND code=200 AND EXISTS (
        SELECT FROM research.job WHERE id=task AND temporary_until<=clock_timestamp()
    ) THEN
        code:=409;
        task:=NULL;
    END IF;
    RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION research.refresh(token bytea, original uuid, k bytea, body_hash bytea, accepted bigint)
RETURNS TABLE(code integer, task uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid:=accounts.premium_member(token,true);
    previous research.job%ROWTYPE; existing research.job%ROWTYPE; amount bigint; current_route text;
BEGIN
    IF uid IS NULL THEN RETURN QUERY SELECT 403,NULL::uuid; RETURN; END IF;
    SELECT * INTO previous FROM research.job WHERE id=original AND member_id=uid AND operation='research';
    IF NOT FOUND THEN RETURN QUERY SELECT 404,NULL::uuid; RETURN; END IF;
    IF previous.state<>'Completed' THEN RETURN QUERY SELECT 409,NULL::uuid; RETURN; END IF;
    SELECT * INTO existing FROM research.job WHERE member_id=uid AND operation='research' AND request_key=k;
    IF FOUND THEN
        IF existing.fingerprint=body_hash AND existing.refresh_of=original AND EXISTS (
            SELECT FROM billing.reservation r WHERE r.job_id=existing.id AND r.ceiling=accepted
        ) THEN RETURN QUERY SELECT 200,existing.id;
        ELSE RETURN QUERY SELECT 409,NULL::uuid; END IF;
        RETURN;
    END IF;
    SELECT research,provider INTO amount,current_route FROM billing.policy FOR SHARE;
    IF accounts.premium_member(token,true) IS DISTINCT FROM uid THEN RETURN QUERY SELECT 403,NULL::uuid; RETURN; END IF;
    IF amount IS NULL THEN
        RETURN QUERY SELECT CASE WHEN previous.intent ? 'provider' THEN 409 ELSE 503 END,NULL::uuid;
        RETURN;
    END IF;
    IF amount IS DISTINCT FROM accepted THEN RETURN QUERY SELECT 409,NULL::uuid; RETURN; END IF;
    -- Preserve completed receipts above. A new request needs consent to a different default.
    IF NOT (previous.intent ? 'provider') AND NOT (previous.intent ? 'preferences')
        AND previous.provider IS DISTINCT FROM current_route THEN
        RETURN QUERY SELECT 409,NULL::uuid; RETURN;
    END IF;
    SELECT s.code,s.task INTO code,task FROM research.submit(token,'research',k,body_hash,
        (previous.intent-'reviewTopic')||'{"deep":true}'::jsonb) s;
    IF code=202 THEN
        UPDATE research.job SET refresh_of=original WHERE id=task;
    END IF;
    RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION research.library(token bytea, cursor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    uid uuid:=accounts.premium_member(token,false);
    cursor_time timestamptz;
    page jsonb; quota jsonb; stamp timestamptz;
BEGIN
    IF uid IS NULL THEN RETURN jsonb_build_object('code',403); END IF;
    IF cursor_id IS NOT NULL THEN
        SELECT created_at INTO cursor_time FROM research.job
        WHERE id=cursor_id AND member_id=uid AND operation='research';
        IF NOT FOUND THEN RETURN jsonb_build_object('code',404); END IF;
    END IF;
    -- The page and usage counters must describe the same set of running jobs.
    stamp:=clock_timestamp();
    WITH rows AS (
        SELECT id,created_at,state FROM research.job
        WHERE member_id=uid AND operation='research'
            AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id))
        ORDER BY created_at DESC,id DESC LIMIT 21
    )
    SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'createdAt',created_at,'state',state)
        ORDER BY created_at DESC,id DESC),'[]') FROM rows),
        (SELECT jsonb_build_object('asOf',stamp,'researchCeilingMicros',p.research,
        'defaultProvider',p.provider,'assistantCeilingMicros',p.assistant,
        'dailyRemainingMicros',greatest(0,p.daily-t.today),'monthlyRemainingMicros',greatest(0,p.monthly-t.month),
        'openSlots',greatest(0,p.concurrency-t.in_progress)) ||
        CASE WHEN cardinality(research.routes(p))>0 THEN jsonb_build_object('providers',research.routes(p))
            ELSE '{}'::jsonb END
        FROM research.usage_for(uid,stamp) t CROSS JOIN billing.policy p) INTO page,quota;
    IF accounts.premium_member(token,false) IS DISTINCT FROM uid THEN RETURN jsonb_build_object('code',403); END IF;
    RETURN jsonb_build_object('items',page-20,'next',CASE WHEN jsonb_array_length(page)>20 THEN page#>'{19,id}' END,
        'allowance',quota);
END $$;

CREATE OR REPLACE FUNCTION research.next_job(route text)
RETURNS TABLE(task uuid,attempt bigint,operation text,intent jsonb,ceiling bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item research.job%ROWTYPE; expiry timestamptz; started timestamptz;
BEGIN
    FOR item IN SELECT j.* FROM research.job j
        WHERE j.provider=route AND (j.temporary_until IS NULL OR j.temporary_until>statement_timestamp())
            AND (j.state='Queued' OR (j.state='Running' AND j.lease_end<=clock_timestamp()))
        ORDER BY j.created_at,j.id LIMIT 32
    LOOP
        SELECT premium_until INTO expiry FROM accounts.member WHERE id=item.member_id FOR SHARE SKIP LOCKED;
        IF NOT FOUND THEN CONTINUE; END IF;
        SELECT j.* INTO item FROM research.job j WHERE j.id=item.id AND
            (j.state='Queued' OR (j.state='Running' AND j.lease_end<=clock_timestamp())) FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN CONTINUE; END IF;
        SELECT r.dispatched_at,r.ceiling INTO started,ceiling FROM billing.reservation r WHERE r.job_id=item.id;
        IF NOT membership.entitled(expiry,clock_timestamp()) OR item.temporary_until<=clock_timestamp() THEN
            PERFORM research.stop(item.id,'Cancelled');
        ELSIF started IS NOT NULL THEN
            PERFORM research.stop(item.id,'Interrupted');
        ELSIF item.generation>=3 OR item.created_at<=clock_timestamp()-interval '30 minutes' THEN
            PERFORM research.stop(item.id,'Failed');
        ELSIF EXISTS (SELECT FROM billing.policy WHERE provider=route
            OR (item.operation='research' AND route=ANY(research_providers))) THEN
            UPDATE research.job SET state='Running',generation=generation+1,sequence=sequence+1,
                lease_end=clock_timestamp()+interval '90 seconds' WHERE id=item.id RETURNING generation INTO attempt;
            task:=item.id; operation:=item.operation; intent:=item.intent;
            RETURN NEXT;
            RETURN;
        END IF;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION research.mark_dispatch(task uuid,attempt bigint,rights bigint,publication bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz; item research.job%ROWTYPE;
BEGIN
    SELECT m.premium_until INTO expiry FROM accounts.member m JOIN research.job j ON j.member_id=m.id
        WHERE j.id=task FOR SHARE OF m;
    SELECT * INTO item FROM research.job WHERE id=task FOR UPDATE;
    IF NOT FOUND OR item.state<>'Running' OR item.generation IS DISTINCT FROM attempt
        OR item.lease_end<=clock_timestamp() THEN RETURN false; END IF;
    IF NOT membership.entitled(expiry,clock_timestamp()) OR item.temporary_until<=clock_timestamp() THEN
        PERFORM research.stop(task,'Cancelled'); RETURN false;
    END IF;
    IF NOT EXISTS (SELECT FROM billing.policy WHERE provider=item.provider
        OR (item.operation='research' AND item.provider=ANY(research_providers)))
        OR NOT EXISTS (SELECT FROM projection.checkpoint p WHERE p.rights=$3 AND p.publication+p.refresh_version=$4)
        THEN RETURN false; END IF;
    UPDATE billing.reservation SET dispatched_at=clock_timestamp()
        WHERE job_id=task AND status='Reserved' AND dispatched_at IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE research.job SET rights_version=$3,publication_version=$4 WHERE id=task;
    RETURN true;
END $$;
COMMIT;
