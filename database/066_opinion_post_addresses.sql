BEGIN;
SET LOCAL ROLE catalog_migration;

-- Two communities name a post in their own way: a post number after /p/, or a post number in the query of the forum index.
-- Only these two hosts may use those forms. Every other address keeps the rule of 065.
ALTER TABLE projection.opinion DROP CONSTRAINT opinion_url_check,
    ADD CONSTRAINT opinion_url_check CHECK (url ~ '^https://((?!([a-z0-9-]+\.)*reddit\.com/)[a-z0-9.-]+/(reviews|posts|threads)/[1-9][0-9]{0,18}|www\.reddit\.com/r/(?![uU]_)[A-Za-z0-9_]{2,21}/comments/[a-z0-9]{4,10}|forum\.headphones\.com/p/[1-9][0-9]{0,18}|www\.audiosciencereview\.com/forum/index\.php\?posts/[1-9][0-9]{0,18}/)$');

COMMIT;
