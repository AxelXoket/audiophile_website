BEGIN;
SET LOCAL ROLE catalog_migration;
-- Stop the account service first. A lock that is still held ends the migration here, with nothing changed.
SET LOCAL lock_timeout='5s';

-- A pending registration lives thirty minutes from its request. Each mailed code is good for ten.
ALTER TABLE accounts.registration ADD COLUMN code_expires_at timestamptz;
UPDATE accounts.registration SET code_expires_at=expires_at;
ALTER TABLE accounts.registration ALTER COLUMN code_expires_at SET NOT NULL;
-- Each browser waits in a row of its own, so a second request for an address cannot take the place of the first.
-- The first one to confirm its code gets the account.
ALTER TABLE accounts.registration DROP CONSTRAINT registration_mail_key_key;
CREATE INDEX registration_mail ON accounts.registration(mail_key);

-- One row per request for a reset code, also for an address without a password account. That row has no member
-- and can change nothing, but a wrong code costs the same work on it. Only a keyed digest of the code is kept,
-- and it is bound to the browser that asked.
CREATE TABLE accounts.reset (
    ticket bytea PRIMARY KEY, member_id uuid REFERENCES accounts.member ON DELETE CASCADE,
    code_hash bytea NOT NULL, attempts integer NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL
);
CREATE INDEX reset_expiry ON accounts.reset(expires_at);
CREATE INDEX reset_member ON accounts.reset(member_id);

-- The counter also clears reset codes that ran out.
CREATE OR REPLACE FUNCTION accounts.hit(k bytea) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n integer;
BEGIN
    INSERT INTO accounts.throttle AS t VALUES (k, 1, clock_timestamp() + interval '10 minutes')
    ON CONFLICT (bucket) DO UPDATE SET
      hits = CASE WHEN t.expires_at <= statement_timestamp() THEN 1 ELSE least(1000, t.hits+1) END,
      expires_at = CASE WHEN t.expires_at <= statement_timestamp()
        THEN statement_timestamp() + interval '10 minutes' ELSE t.expires_at END
    RETURNING hits INTO n;
    IF n = 1 THEN
        DELETE FROM accounts.throttle WHERE bucket IN
          (SELECT bucket FROM accounts.throttle WHERE expires_at <= statement_timestamp() LIMIT 32 FOR UPDATE SKIP LOCKED);
        DELETE FROM accounts.registration WHERE ticket IN
          (SELECT ticket FROM accounts.registration WHERE expires_at <= statement_timestamp() LIMIT 16 FOR UPDATE SKIP LOCKED);
        DELETE FROM accounts.challenge WHERE ticket IN
          (SELECT ticket FROM accounts.challenge WHERE expires_at <= statement_timestamp() LIMIT 16 FOR UPDATE SKIP LOCKED);
        DELETE FROM accounts.reset WHERE ticket IN
          (SELECT ticket FROM accounts.reset WHERE expires_at <= statement_timestamp() LIMIT 16 FOR UPDATE SKIP LOCKED);
    END IF;
    RETURN n;
END $$;

-- One address is mailed at most once a minute, whoever asks and from whatever browser. The service names the
-- second, the same one it seals into the cookie, so both ends count alike. The address key is its own bucket,
-- and no counter uses it. A count of zero marks the row as a time and not a count.
CREATE FUNCTION accounts.mail_gap(e bytea, at bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF e IS NULL OR at IS NULL THEN RETURN false; END IF;
    INSERT INTO accounts.throttle AS t VALUES (e, 0, to_timestamp(at+60))
    ON CONFLICT (bucket) DO UPDATE SET expires_at=excluded.expires_at
    WHERE t.expires_at <= to_timestamp(at);
    RETURN FOUND;
END $$;

-- A registration message leaves only for a name and an address without an account, and only when the address was
-- not mailed within the last minute. The minute is asked for last, so a request that is refused leaves it alone.
CREATE FUNCTION accounts.registration_gap(u bytea, e bytea, at bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF EXISTS (SELECT FROM accounts.member WHERE login_key=u OR mail_key=e) THEN RETURN false; END IF;
    RETURN accounts.mail_gap(e,at);
END $$;

-- The row is written first, so it is there for a later code even when no message may leave yet. A name or an
-- address that has an account gets a row too: no message leaves for it and no code confirms it, but a wrong code
-- costs the same work on it as on any other row. A form sent again keeps the code it has until a new one leaves,
-- and the row takes the password of the form that is processed last. Every function locks the registration row
-- before the minute of the address.
DROP FUNCTION accounts.reserve_registration(bytea,bytea,bytea,text,bytea);
CREATE FUNCTION accounts.reserve_registration(t bytea, u bytea, e bytea, p text, c bytea, at bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    INSERT INTO accounts.registration (ticket,login_key,mail_key,password_hash,code_hash,expires_at,code_expires_at)
    VALUES (t,u,e,p,c,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '10 minutes')
    ON CONFLICT(ticket) DO UPDATE SET password_hash=p;
    IF NOT accounts.registration_gap(u,e,at) THEN RETURN false; END IF;
    UPDATE accounts.registration SET code_hash=c,attempts=0,expires_at=clock_timestamp()+interval '30 minutes',
        code_expires_at=clock_timestamp()+interval '10 minutes' WHERE ticket=t;
    RETURN true;
END $$;

-- A new code replaces the old one and starts its five tries again. The thirty minutes of the row do not move.
CREATE FUNCTION accounts.renew_registration(t bytea, c bytea, at bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE u bytea; e bytea;
BEGIN
    SELECT login_key,mail_key INTO u,e FROM accounts.registration
        WHERE ticket=t AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND OR c IS NULL THEN RETURN false; END IF;
    IF NOT accounts.registration_gap(u,e,at) THEN RETURN false; END IF;
    UPDATE accounts.registration SET code_hash=c,attempts=0,
        code_expires_at=least(expires_at,clock_timestamp()+interval '10 minutes') WHERE ticket=t;
    RETURN true;
END $$;

-- A code that ran out fails like a wrong ticket. A wrong code uses one of five tries. The first browser to confirm
-- gets the account, and every other row that waits for its address ends with it. Those rows are locked in one
-- order, so two browsers that confirm at once take turns.
CREATE OR REPLACE FUNCTION accounts.verify_registration(t bytea, c bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r accounts.registration%ROWTYPE;
BEGIN
    IF c IS NULL THEN RETURN false; END IF;
    PERFORM 1 FROM accounts.registration WHERE mail_key=(SELECT mail_key FROM accounts.registration WHERE ticket=t)
        ORDER BY ticket FOR UPDATE;
    SELECT * INTO r FROM accounts.registration WHERE ticket=t;
    IF NOT FOUND OR r.expires_at <= clock_timestamp() OR r.code_expires_at <= clock_timestamp()
        OR r.attempts >= 5 THEN RETURN false; END IF;
    IF r.code_hash <> c THEN
        UPDATE accounts.registration SET attempts=attempts+1 WHERE ticket=t;
        RETURN false;
    END IF;
    DELETE FROM accounts.registration WHERE ticket=t;
    INSERT INTO accounts.member(login_key,mail_key,password_hash) VALUES(r.login_key,r.mail_key,r.password_hash)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN false; END IF;
    DELETE FROM accounts.registration WHERE mail_key=r.mail_key;
    RETURN true;
END $$;

-- Every request leaves a row. True means that a message goes out: the address signs in with a password and was
-- not mailed within the last minute.
CREATE FUNCTION accounts.reserve_reset(t bytea, e bytea, c bytea, at bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid;
BEGIN
    IF t IS NULL OR c IS NULL THEN RETURN false; END IF;
    -- The lock holds the member until the row is written, so a reset or a deletion under way finishes first.
    SELECT id INTO uid FROM accounts.member WHERE mail_key=e FOR SHARE;
    INSERT INTO accounts.reset(ticket,member_id,code_hash,expires_at)
        VALUES(t,uid,c,clock_timestamp()+interval '10 minutes');
    IF uid IS NULL THEN RETURN false; END IF;
    RETURN accounts.mail_gap(e,at);
END $$;

-- The right code changes the password and closes every way in that the old one opened: sessions, pending second
-- steps and sign-ins that started earlier. Two-step sign-in and its recovery codes stay as they are. Without a
-- password the call only judges the code, so the service can refuse a wrong one before it hashes anything. Such a
-- call changes nothing of the member and does not wait for it.
CREATE FUNCTION accounts.reset_password(t bytea, c bytea, p text, u bytea, e bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid; m accounts.member%ROWTYPE; r accounts.reset%ROWTYPE;
BEGIN
    SELECT member_id INTO uid FROM accounts.reset WHERE ticket=t;
    IF NOT FOUND THEN RETURN 'invalid'; END IF;
    IF p IS NOT NULL THEN SELECT * INTO m FROM accounts.member WHERE id=uid FOR UPDATE; END IF;
    SELECT * INTO r FROM accounts.reset WHERE ticket=t FOR UPDATE;
    IF NOT FOUND OR r.expires_at <= clock_timestamp() OR r.attempts >= 5 THEN RETURN 'invalid'; END IF;
    -- A row without a member counts its tries like any other and never passes.
    IF r.member_id IS NULL OR c IS NULL OR r.code_hash <> c THEN
        UPDATE accounts.reset SET attempts=attempts+1 WHERE ticket=t;
        RETURN 'invalid';
    END IF;
    -- Only the holder of the right code learns that a password repeats the name or the address. The code stays usable.
    IF p IS NULL OR u IS NULL OR e IS NULL OR m.login_key=u OR m.mail_key=e THEN RETURN 'weak'; END IF;
    UPDATE accounts.member SET password_hash=p,last_signout=accounts.login_position() WHERE id=uid;
    DELETE FROM accounts.challenge WHERE member_id=uid;
    DELETE FROM accounts.session WHERE account_id=uid;
    DELETE FROM accounts.reset WHERE member_id=uid;
    RETURN 'done';
END $$;

-- A sign-in reads the password before it takes the member lock, so a reset can finish in between. The password
-- that was checked comes along and must still be the member's when the lock is held.
CREATE FUNCTION accounts.start_session(g bytea, local_id uuid, t bytea, keep boolean, mobile boolean, started bigint,
    checked text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text;
BEGIN
    IF started IS NULL OR started<=0 THEN RETURN 'invalid'; END IF;
    result:=accounts.begin_login(g,local_id,t,keep);
    -- begin_login holds the member lock. Roll back its session or challenge if sign-out or a new password won.
    IF EXISTS (SELECT FROM accounts.member WHERE (id=local_id OR google_key=g)
        AND (last_signout>=started OR password_hash IS DISTINCT FROM checked)) THEN
        RAISE EXCEPTION USING ERRCODE='P0401';
    END IF;
    IF result='signed' AND mobile IS NOT NULL THEN
        UPDATE accounts.session SET mobile_hint=mobile WHERE digest=t;
    END IF;
    RETURN result;
EXCEPTION WHEN SQLSTATE 'P0401' THEN RETURN 'invalid';
END $$;

-- The older form brings no password, so it opens a session only for a member who has none.
CREATE OR REPLACE FUNCTION accounts.start_session(g bytea, local_id uuid, t bytea, keep boolean, mobile boolean,
    started bigint)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT accounts.start_session(g, local_id, t, keep, mobile, started, NULL)
$$;

GRANT EXECUTE ON FUNCTION accounts.reserve_registration,accounts.renew_registration,accounts.reserve_reset,
    accounts.reset_password,accounts.start_session(bytea,uuid,bytea,boolean,boolean,bigint,text) TO catalog_account;
COMMIT;
