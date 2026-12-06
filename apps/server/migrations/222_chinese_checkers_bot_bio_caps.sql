-- 222_chinese_checkers_bot_bio_caps.sql
-- Capitalize "Chinese Checkers" in the bot profile bios seeded by migration 217
-- to match the title-cased variant name used across the site (#1232).
UPDATE bot_profiles
SET bio = REPLACE(bio, 'Chinese checkers', 'Chinese Checkers'),
    updated_at = now()
WHERE id LIKE 'chinese-checkers-level-%'
  AND bio LIKE '%Chinese checkers%';
