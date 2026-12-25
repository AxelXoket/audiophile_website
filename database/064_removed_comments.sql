BEGIN;
SET LOCAL ROLE catalog_migration;

-- A removed comment with visible replies keeps its place. Its text, author, likes and reports are deleted.
ALTER TABLE accounts.comment ALTER COLUMN author DROP NOT NULL, ALTER COLUMN body DROP NOT NULL,
    ADD CONSTRAINT comment_removed CHECK ((author IS NULL)=(body IS NULL) AND (body IS NOT NULL OR NOT hidden));

-- Triggers cover every path: the author, a moderator and the erasure of an account.
CREATE FUNCTION accounts.keep_thread() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM accounts.comment r
        WHERE r.variant=OLD.variant AND r.parent=OLD.id AND NOT r.hidden) THEN
        RETURN OLD;
    END IF;
    DELETE FROM accounts.comment_like WHERE target=OLD.id;
    DELETE FROM accounts.comment_report WHERE target=OLD.id;
    UPDATE accounts.comment SET author=NULL,body=NULL,hidden=false WHERE id=OLD.id AND body IS NOT NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER keep_thread BEFORE DELETE ON accounts.comment
    FOR EACH ROW EXECUTE FUNCTION accounts.keep_thread();

-- An empty place goes with its last visible reply. A hidden reply holds none. The loop keeps a long chain off the stack.
CREATE FUNCTION accounts.prune_thread() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE place uuid:=OLD.parent; above uuid;
BEGIN
    WHILE place IS NOT NULL LOOP
        -- Another reply, or the comment itself, may be leaving at the same time. Wait before looking.
        SELECT parent INTO above FROM accounts.comment WHERE id=place FOR UPDATE;
        DELETE FROM accounts.comment WHERE id=place AND body IS NULL;
        EXIT WHEN NOT FOUND;
        place:=above;
    END LOOP;
    RETURN NULL;
END $$;
CREATE TRIGGER prune_deleted AFTER DELETE ON accounts.comment
    FOR EACH ROW WHEN (OLD.body IS NOT NULL AND NOT OLD.hidden) EXECUTE FUNCTION accounts.prune_thread();
CREATE TRIGGER prune_hidden AFTER UPDATE OF hidden ON accounts.comment
    FOR EACH ROW WHEN (NEW.hidden) EXECUTE FUNCTION accounts.prune_thread();

CREATE OR REPLACE FUNCTION accounts.resolve_report(target_id uuid, hide boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM 1 FROM accounts.comment WHERE id=target_id AND NOT hidden FOR UPDATE;
    IF NOT FOUND OR hide IS NULL THEN RETURN false; END IF;
    DELETE FROM accounts.comment_report WHERE target=target_id;
    IF NOT FOUND THEN RETURN false; END IF;
    IF hide THEN
        IF EXISTS (SELECT FROM accounts.comment WHERE parent=target_id AND NOT hidden) THEN
            DELETE FROM accounts.comment WHERE id=target_id;
        ELSE
            UPDATE accounts.comment SET hidden=true WHERE id=target_id;
        END IF;
    END IF;
    RETURN true;
END $$;

CREATE OR REPLACE FUNCTION accounts.comment_action(token bytea, product text, action text, target_id uuid,
    cursor_id uuid, message text, pen text)
RETURNS TABLE(code integer, document jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    uid uuid;
    my_name text;
    page jsonb;
    new_id uuid;
BEGIN
    IF action IS DISTINCT FROM 'public' THEN
        uid:=nullif(current_setting('app.account_id',true),'')::uuid;
        IF uid IS NULL OR NOT EXISTS (SELECT FROM accounts.session
            WHERE account_id=uid AND digest=token AND expires_at>clock_timestamp()) THEN
            RETURN QUERY SELECT 401,NULL::jsonb; RETURN;
        END IF;
        PERFORM 1 FROM accounts.member WHERE id=uid FOR NO KEY UPDATE;
        IF NOT FOUND THEN RETURN QUERY SELECT 401,NULL::jsonb; RETURN; END IF;
        SELECT label INTO my_name FROM accounts.pen_name WHERE member_id=uid;
    END IF;
    IF action='delete' THEN
        IF NOT EXISTS (SELECT FROM accounts.comment WHERE id=target_id AND variant=product AND author=uid) THEN
            RETURN QUERY SELECT 404,NULL::jsonb; RETURN;
        END IF;
        DELETE FROM accounts.comment WHERE id=target_id;
        RETURN QUERY SELECT 204,NULL::jsonb; RETURN;
    END IF;
    IF NOT EXISTS (SELECT FROM read_model.variant_ids WHERE id=product) THEN
        RETURN QUERY SELECT 404,NULL::jsonb; RETURN;
    END IF;
    IF target_id IS NOT NULL THEN
        -- The replies to a removed comment can be read. Nothing new can be attached to it.
        PERFORM 1 FROM accounts.comment WHERE id=target_id AND variant=product AND NOT hidden
            AND (body IS NOT NULL OR action IN ('public','member')) FOR KEY SHARE;
        IF NOT FOUND THEN RETURN QUERY SELECT 404,NULL::jsonb; RETURN; END IF;
    END IF;
    IF action IN ('public','member') THEN
        IF cursor_id IS NOT NULL AND NOT EXISTS (SELECT FROM accounts.comment c
            WHERE c.id=cursor_id AND c.variant=product AND NOT c.hidden AND c.parent IS NOT DISTINCT FROM target_id) THEN
            RETURN QUERY SELECT 409,NULL::jsonb; RETURN;
        END IF;
        WITH batch AS MATERIALIZED (
            SELECT * FROM accounts.comment c WHERE c.variant=product AND NOT c.hidden AND c.parent IS NOT DISTINCT FROM target_id
                AND (cursor_id IS NULL OR c.id<cursor_id) ORDER BY c.id DESC LIMIT 26
        ), visible AS (SELECT * FROM batch ORDER BY id DESC LIMIT 25)
        SELECT jsonb_build_object('items',coalesce(jsonb_agg(
            jsonb_build_object('id',c.id,'parent',c.parent,'text',c.body,'createdAt',c.created,
                'replies',(SELECT count(*) FROM accounts.comment r WHERE r.variant=product AND r.parent=c.id AND NOT r.hidden),
                'likes',(SELECT count(*) FROM accounts.comment_like l WHERE l.target=c.id))
            || CASE WHEN uid IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('name',n.label,
                'mine',c.author IS NOT DISTINCT FROM uid,'liked',EXISTS (SELECT FROM accounts.comment_like l
                    WHERE l.target=c.id AND l.voter=uid)) END ORDER BY c.id DESC),'[]'::jsonb),
            'next',CASE WHEN (SELECT count(*) FROM batch)>25 THEN (SELECT id FROM visible ORDER BY id LIMIT 1) END)
            || CASE WHEN uid IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('myName',my_name,
                'remainingMs',(SELECT least(60000,floor(extract(epoch FROM (expires_at-clock_timestamp()))*1000))
                    FROM accounts.session WHERE digest=token AND account_id=uid)) END
        INTO page FROM visible c LEFT JOIN accounts.pen_name n ON n.member_id=c.author;
        RETURN QUERY SELECT 200,page; RETURN;
    END IF;
    IF action='post' THEN
        IF message IS NULL OR btrim(message)='' OR length(message)>2000 OR
            (my_name IS NULL AND (pen IS NULL OR length(pen) NOT BETWEEN 2 AND 32 OR
            pen<>btrim(pen) OR pen ~ '[[:cntrl:]@<>]')) THEN
            RETURN QUERY SELECT 422,NULL::jsonb; RETURN;
        END IF;
        IF EXISTS (SELECT FROM accounts.comment WHERE author=uid AND variant=product AND body=message
            AND parent IS NOT DISTINCT FROM target_id AND created>clock_timestamp()-interval '1 minute')
            OR (SELECT count(*) FROM accounts.comment WHERE author=uid
                AND created>clock_timestamp()-interval '1 minute')>=30 THEN
            RETURN QUERY SELECT 429,NULL::jsonb; RETURN;
        END IF;
        IF my_name IS NULL THEN
            INSERT INTO accounts.pen_name VALUES(uid,pen) ON CONFLICT DO NOTHING;
            IF NOT FOUND THEN RETURN QUERY SELECT 409,NULL::jsonb; RETURN; END IF;
        ELSIF pen IS NOT NULL AND pen<>my_name THEN
            RETURN QUERY SELECT 409,NULL::jsonb; RETURN;
        END IF;
        INSERT INTO accounts.comment(variant,author,parent,body) VALUES(product,uid,target_id,message)
            RETURNING id INTO new_id;
        RETURN QUERY SELECT 201,jsonb_build_object('id',new_id); RETURN;
    END IF;
    IF target_id IS NOT NULL AND action='report' THEN
        IF EXISTS (SELECT FROM accounts.comment WHERE id=target_id AND author=uid) THEN
            RETURN QUERY SELECT 422,NULL::jsonb; RETURN;
        END IF;
        INSERT INTO accounts.comment_report(target,reporter) VALUES(target_id,uid) ON CONFLICT DO NOTHING;
    ELSIF target_id IS NOT NULL AND action='like' THEN
        INSERT INTO accounts.comment_like(target,voter) VALUES(target_id,uid) ON CONFLICT DO NOTHING;
    ELSIF target_id IS NOT NULL AND action='unlike' THEN
        DELETE FROM accounts.comment_like WHERE target=target_id AND voter=uid;
    ELSE
        RETURN QUERY SELECT 422,NULL::jsonb; RETURN;
    END IF;
    RETURN QUERY SELECT 204,NULL::jsonb;
END $$;
COMMIT;
