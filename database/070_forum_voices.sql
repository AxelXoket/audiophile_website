BEGIN;
SET LOCAL ROLE catalog_migration;

-- A review site speaks with one voice. A forum is a place where each post has a writer of its own, so its posts count by
-- person, document and digest alone.
CREATE OR REPLACE FUNCTION projection.distinct_opinions(product text, required integer,
    OUT picked projection.current_opinion[], OUT truncated boolean)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    item projection.current_opinion;
    seen text[]:='{}'; signatures text[]; scope text;
    examined integer:=0;
BEGIN
    picked:='{}';
    FOR item IN
        SELECT * FROM projection.current_opinion
        WHERE id=product AND reviewed_at IS NOT NULL AND (allowed & required)=required
        ORDER BY observed_at DESC,key LIMIT 121
    LOOP
        examined:=examined+1;
        EXIT WHEN examined>120;
        scope:=item.topic||'/'||item.setting||'/';
        signatures:=ARRAY[scope||'person/'||item.contributor,scope||'document/'||item.original,scope||'digest/'||item.digest];
        IF item.field<>'community' THEN signatures:=signatures||(scope||'source/'||item.root_key); END IF;
        -- A rejected copy cannot suppress an independent, older observation.
        CONTINUE WHEN seen && signatures;
        seen:=seen||signatures;
        picked:=array_append(picked,item);
    END LOOP;
    truncated:=examined>120;
END $$;

COMMIT;
