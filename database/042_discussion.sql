BEGIN;
CREATE ROLE catalog_moderation NOLOGIN;
SET LOCAL ROLE catalog_migration;

-- A public pen name is chosen separately from every login identifier.
CREATE TABLE accounts.pen_name (
    member_id uuid PRIMARY KEY REFERENCES accounts.member ON DELETE CASCADE,
    label text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 32
        AND label = btrim(label) AND label !~ '[[:cntrl:]@<>]')
);
CREATE UNIQUE INDEX pen_name_case ON accounts.pen_name (lower(label));

CREATE TABLE accounts.comment (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    variant text NOT NULL,
    author uuid NOT NULL REFERENCES accounts.pen_name ON DELETE CASCADE,
    parent uuid,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000 AND btrim(body) <> ''),
    created timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id,variant),
    FOREIGN KEY (parent,variant) REFERENCES accounts.comment(id,variant) ON DELETE SET NULL (parent)
);
CREATE INDEX comment_by_thread ON accounts.comment(variant,parent,id DESC);
CREATE INDEX comment_by_author ON accounts.comment(author,id DESC);
CREATE TABLE accounts.comment_like (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    target uuid NOT NULL REFERENCES accounts.comment ON DELETE CASCADE,
    voter uuid NOT NULL REFERENCES accounts.member ON DELETE CASCADE,
    UNIQUE(target,voter)
);
CREATE INDEX likes_by_voter ON accounts.comment_like(voter,id DESC);

-- Moderators can only see reported text and can dismiss or hide it.
GRANT USAGE ON SCHEMA accounts TO catalog_moderation;
ALTER TABLE accounts.comment ADD COLUMN hidden boolean NOT NULL DEFAULT false;
CREATE INDEX comment_rate ON accounts.comment(author,created DESC);
CREATE TABLE accounts.comment_report (
    target uuid NOT NULL REFERENCES accounts.comment ON DELETE CASCADE,
    reporter uuid NOT NULL REFERENCES accounts.member ON DELETE CASCADE,
    created timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(target,reporter)
);
CREATE VIEW accounts.reported_comments WITH (security_barrier=true) AS
    SELECT c.id,c.variant,c.body,count(*) AS reports,min(r.created) AS first_report
    FROM accounts.comment c JOIN accounts.comment_report r ON r.target=c.id
    WHERE NOT c.hidden GROUP BY c.id;
GRANT SELECT ON accounts.reported_comments TO catalog_moderation;
CREATE FUNCTION accounts.resolve_report(target_id uuid, hide boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM 1 FROM accounts.comment WHERE id=target_id AND NOT hidden FOR UPDATE;
    IF NOT FOUND OR hide IS NULL THEN RETURN false; END IF;
    DELETE FROM accounts.comment_report WHERE target=target_id;
    IF NOT FOUND THEN RETURN false; END IF;
    IF hide THEN
        UPDATE accounts.comment SET hidden=true WHERE id=target_id;
        UPDATE accounts.comment SET parent=NULL WHERE parent=target_id;
    END IF;
    RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION accounts.resolve_report FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.resolve_report TO catalog_moderation;

CREATE FUNCTION accounts.comment_action(token bytea, product text, action text, target_id uuid,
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
        DELETE FROM accounts.comment WHERE id=target_id AND variant=product AND author=uid;
        RETURN QUERY SELECT CASE WHEN FOUND THEN 204 ELSE 404 END,NULL::jsonb; RETURN;
    END IF;
    IF NOT EXISTS (SELECT FROM read_model.variant_ids WHERE id=product) THEN
        RETURN QUERY SELECT 404,NULL::jsonb; RETURN;
    END IF;
    IF target_id IS NOT NULL THEN
        PERFORM 1 FROM accounts.comment WHERE id=target_id AND variant=product AND NOT hidden FOR KEY SHARE;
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
                'mine',c.author=uid,'liked',EXISTS (SELECT FROM accounts.comment_like l
                    WHERE l.target=c.id AND l.voter=uid)) END ORDER BY c.id DESC),'[]'::jsonb),
            'next',CASE WHEN (SELECT count(*) FROM batch)>25 THEN (SELECT id FROM visible ORDER BY id LIMIT 1) END)
            || CASE WHEN uid IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('myName',my_name,
                'remainingMs',(SELECT least(60000,floor(extract(epoch FROM (expires_at-clock_timestamp()))*1000))
                    FROM accounts.session WHERE digest=token AND account_id=uid)) END
        INTO page FROM visible c JOIN accounts.pen_name n ON n.member_id=c.author;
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

REVOKE ALL ON FUNCTION accounts.comment_action(bytea,text,text,uuid,uuid,text,text) FROM PUBLIC;

CREATE FUNCTION accounts.discuss(token bytea, product text, action text, target_id uuid,
    cursor_id uuid, message text, pen text)
RETURNS TABLE(code integer, document jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE answer record;
BEGIN
    SELECT * INTO STRICT answer FROM accounts.comment_action(token,product,action,target_id,cursor_id,message,pen);
    IF action='member' AND answer.code=200 AND coalesce((answer.document->>'remainingMs')::int,0)<1 THEN
        RAISE SQLSTATE 'P0421';
    END IF;
    -- A row lock or a concurrent claim on a name can outlast a session.
    IF action IS DISTINCT FROM 'public' AND NOT EXISTS (SELECT FROM accounts.session
        WHERE account_id=nullif(current_setting('app.account_id',true),'')::uuid
        AND digest=token AND expires_at>clock_timestamp()) THEN
        RAISE SQLSTATE 'P0421';
    END IF;
    RETURN QUERY SELECT answer.code,answer.document;
EXCEPTION WHEN SQLSTATE 'P0421' THEN
    -- Roll back this call, including any name, comment or like already written.
    RETURN QUERY SELECT 401,NULL::jsonb;
END $$;

CREATE FUNCTION accounts.discussion_export(token bytea, section text, after_key text)
RETURNS TABLE(code integer, document jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    uid uuid:=nullif(current_setting('app.account_id',true),'')::uuid;
    cursor_id uuid;
    deadline timestamptz;
    result jsonb;
BEGIN
    SELECT least(expires_at,issued_at+interval '5 minutes') INTO deadline FROM accounts.session
        WHERE account_id=uid AND digest=token AND issued_at<=clock_timestamp() FOR SHARE;
    IF deadline IS NULL OR deadline<=clock_timestamp() THEN RETURN QUERY SELECT 403,NULL::jsonb; RETURN; END IF;
    IF section NOT IN ('comments','likes') OR section IS NULL OR
        (after_key IS NOT NULL AND NOT pg_input_is_valid(after_key,'uuid')) THEN
        RETURN QUERY SELECT 422,NULL::jsonb; RETURN;
    END IF;
    cursor_id:=after_key::uuid;
    IF cursor_id::text<>after_key THEN RETURN QUERY SELECT 422,NULL::jsonb; RETURN; END IF;
    IF cursor_id IS NOT NULL AND NOT (CASE WHEN section='comments' THEN
        EXISTS(SELECT FROM accounts.comment WHERE id=cursor_id AND author=uid)
        ELSE EXISTS(SELECT FROM accounts.comment_like WHERE id=cursor_id AND voter=uid) END) THEN
        RETURN QUERY SELECT 409,NULL::jsonb; RETURN;
    END IF;
    WITH batch AS MATERIALIZED (
        SELECT id,jsonb_build_object('id',id,'variantId',variant,'text',body,'parent',parent,
            'createdAt',created,'name',(SELECT label FROM accounts.pen_name WHERE member_id=uid)) AS content
        FROM accounts.comment WHERE section='comments' AND author=uid AND (cursor_id IS NULL OR id<cursor_id)
        UNION ALL
        SELECT id,jsonb_build_object('id',id,'commentId',target)
        FROM accounts.comment_like WHERE section='likes' AND voter=uid AND (cursor_id IS NULL OR id<cursor_id)
        ORDER BY id DESC LIMIT 26
    ), visible AS (SELECT * FROM batch ORDER BY id DESC LIMIT 25)
    SELECT jsonb_build_object('version',1,'section',section,
        'items',coalesce(jsonb_agg(content ORDER BY id DESC),'[]'::jsonb),
        'next',CASE WHEN (SELECT count(*) FROM batch)>25 THEN (SELECT id FROM visible ORDER BY id LIMIT 1) END)
    INTO result FROM visible;
    IF deadline<=clock_timestamp() THEN RETURN QUERY SELECT 403,NULL::jsonb; RETURN; END IF;
    RETURN QUERY SELECT 200,result;
END $$;
REVOKE ALL ON FUNCTION accounts.discuss(bytea,text,text,uuid,uuid,text,text),
    accounts.discussion_export(bytea,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accounts.discuss(bytea,text,text,uuid,uuid,text,text),
    accounts.discussion_export(bytea,text,text) TO catalog_account;
COMMIT;
