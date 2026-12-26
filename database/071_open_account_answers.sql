-- Stop the account service first. The version before this migration does not start after it.
BEGIN;
SET LOCAL ROLE catalog_migration;

-- A sign-in opens no account. An identity that nobody registered is named as unknown.
CREATE OR REPLACE FUNCTION accounts.begin_login(g bytea, local_id uuid, t bytea, keep boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE uid uuid; needs_factor boolean;
BEGIN
    IF g IS NOT NULL AND local_id IS NULL THEN
        SELECT id,factor IS NOT NULL INTO uid,needs_factor FROM accounts.member WHERE google_key=g FOR UPDATE;
        IF uid IS NULL THEN RETURN 'unknown'; END IF;
    ELSIF g IS NULL THEN
        SELECT id,factor IS NOT NULL INTO uid,needs_factor FROM accounts.member
            WHERE id=local_id AND google_key IS NULL FOR UPDATE;
    END IF;
    IF uid IS NULL THEN RETURN 'invalid'; END IF;
    DELETE FROM accounts.session WHERE account_id=uid AND expires_at <= clock_timestamp();
    IF needs_factor THEN
        INSERT INTO accounts.challenge(ticket,member_id,remember,expires_at)
            VALUES(t,uid,keep,clock_timestamp()+interval '5 minutes');
        RETURN 'factor';
    END IF;
    INSERT INTO accounts.session VALUES(t,uid,clock_timestamp()+
        CASE WHEN keep THEN interval '720 hours' ELSE interval '8 hours' END,clock_timestamp());
    RETURN 'signed';
END $$;

-- The registration form opens the account of a Google identity. One that is there already stays as it is.
CREATE FUNCTION accounts.register_google(g bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF g IS NULL THEN RETURN false; END IF;
    INSERT INTO accounts.member(google_key) VALUES(g) ON CONFLICT (google_key) DO NOTHING;
    RETURN true;
END $$;

-- A message that did not leave gives its address the minute back. Only the asking of that second is taken back.
CREATE FUNCTION accounts.mail_failed(e bytea, at bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    DELETE FROM accounts.throttle WHERE bucket=e AND hits=0 AND expires_at=to_timestamp(at+60)
$$;

GRANT EXECUTE ON FUNCTION accounts.register_google,accounts.mail_failed TO catalog_account;
COMMIT;
