BEGIN;
SET LOCAL ROLE catalog_migration;

-- A listener often judges the whole tone and names no single range. Three more forums name a post in their own way.
-- Only these hosts may use those forms. Every other address keeps the rule of 066.
ALTER TABLE projection.opinion
    DROP CONSTRAINT opinion_topic_check,
    ADD CONSTRAINT opinion_topic_check CHECK (topic IN ('bass','vocals','treble','soundstage','comfort','isolation',
        'leakage','durability','firmware','fit','issue','tone')),
    DROP CONSTRAINT opinion_url_check,
    ADD CONSTRAINT opinion_url_check CHECK (url ~ '^https://((?!([a-z0-9-]+\.)*reddit\.com/)[a-z0-9.-]+/(reviews|posts|threads)/[1-9][0-9]{0,18}|www\.reddit\.com/r/(?![uU]_)[A-Za-z0-9_]{2,21}/comments/[a-z0-9]{4,10}|forum\.headphones\.com/p/[1-9][0-9]{0,18}|www\.audiosciencereview\.com/forum/index\.php\?posts/[1-9][0-9]{0,18}/|www\.computerbase\.de/forum/posts/[1-9][0-9]{0,18}/|www\.ozbargain\.com\.au/node/[1-9][0-9]{0,18}#comment-[1-9][0-9]{0,18}|forum\.mp3store\.pl/topic/[1-9][0-9]{0,9}-[a-z0-9-]{1,80}/\?do=findComment&comment=[1-9][0-9]{0,18})$');

COMMIT;
