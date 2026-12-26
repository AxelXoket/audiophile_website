BEGIN;
SET LOCAL ROLE catalog_migration;

-- The account service answers whether two-step sign-in is on. Only the member of the entered session is read,
-- and only this one fact leaves. The secret and the recovery codes stay behind the function.
CREATE FUNCTION accounts.factor_enabled(token bytea) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT m.factor IS NOT NULL FROM accounts.session s JOIN accounts.member m ON m.id=s.account_id
    WHERE s.digest=token AND s.expires_at>clock_timestamp()
        AND s.account_id=nullif(current_setting('app.account_id',true),'')::uuid
$$;
GRANT EXECUTE ON FUNCTION accounts.factor_enabled TO catalog_account;

COMMIT;
