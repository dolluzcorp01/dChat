-- ----------------------------------------------------------------------------
--  036  ONE TEAM CHAT PER TEAM
--
--  RUN AS: root, or any account that may ALTER and INSERT in `dchat`.
--  DATABASE: dchat. Nothing in dadmin or depr is touched.
--  SAFE TO RUN TWICE: yes. The column is added only if it is missing, and
--  the backfill only ever makes a room for a team that has none.
--
--  WHAT THIS IS FOR.
--  dChat used to give every new workspace two channels, # general and
--  # daily-updates. Pavithran tested that on 28 December and replaced it:
--  every team now has exactly ONE room, it carries the team's own name, and
--  everybody in the team is in it. Nobody can leave it or rename it from
--  inside dChat; renaming the team renames it; archiving the team closes it.
--
--  WHAT IT CHANGES.
--    1. conversation.is_team_chat    the marker, 0 for every existing room
--    2. conversation.team_chat_key   a generated column, team_id when the
--                                    row is a team chat and NULL otherwise,
--                                    with a UNIQUE key on it. That is how
--                                    "one per team" is held by the database
--                                    rather than hoped for in the code:
--                                    MySQL has no partial index, and NULLs
--                                    do not collide in a unique key, so the
--                                    one row per team that carries a value
--                                    is the one row that is constrained.
--    3. a team chat for every team that has none, with its members
--    4. the rooms of archived teams closed, so an archived team's chat is
--       read-only from the first moment rather than the next edit
--
--  WHAT IT LEAVES ALONE.
--  Every existing channel. A room somebody has spoken in is history. They
--  stay readable and stay in step with their team's membership. Archiving
--  the empty ones is a separate, local, optional script:
--  sql/local/archive_auto_made_channels.sql.
-- ----------------------------------------------------------------------------

USE `dchat`;


-- ── 0. The guard: this file is 036 and it is not first ──────────────────
--
--  Run out of order it would add a column to a table that is not there, or
--  backfill rooms for teams that do not exist yet. It stops with a sentence
--  saying what to run instead rather than half building something.

DROP PROCEDURE IF EXISTS `zz_handover_check_036`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_036`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversation'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '036 is out of order. Run 012 first: there is no `conversation` table to mark.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'team'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '036 is out of order. Run 007 first: there is no `team` table, so there are no team chats to make.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_036`();
DROP PROCEDURE `zz_handover_check_036`;


-- ── 1. Before ───────────────────────────────────────────────────────────

SELECT COUNT(*) AS teams_live
  FROM `team` WHERE `deleted_time` IS NULL;

SELECT COUNT(*) AS conversations_now FROM `conversation`;


-- ── 2. The marker ───────────────────────────────────────────────────────

SET @zz_036_col = (
    SELECT COUNT(*) FROM `information_schema`.`COLUMNS`
     WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_NAME` = 'conversation'
       AND `COLUMN_NAME` = 'is_team_chat');

SET @zz_036_sql = IF(@zz_036_col = 0,
    'ALTER TABLE `conversation`
       ADD COLUMN `is_team_chat` TINYINT(1) NOT NULL DEFAULT 0 AFTER `is_private`',
    'SELECT ''is_team_chat was already there'' AS note');
PREPARE zz_036 FROM @zz_036_sql; EXECUTE zz_036; DEALLOCATE PREPARE zz_036;


-- ── 3. One per team, held by the database ───────────────────────────────

SET @zz_036_key = (
    SELECT COUNT(*) FROM `information_schema`.`COLUMNS`
     WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_NAME` = 'conversation'
       AND `COLUMN_NAME` = 'team_chat_key');

SET @zz_036_sql = IF(@zz_036_key = 0,
    'ALTER TABLE `conversation`
       ADD COLUMN `team_chat_key` INT UNSIGNED
         GENERATED ALWAYS AS (IF(`is_team_chat` = 1, `team_id`, NULL)) STORED,
       ADD UNIQUE KEY `uq_conversation_team_chat` (`team_chat_key`)',
    'SELECT ''team_chat_key was already there'' AS note');
PREPARE zz_036 FROM @zz_036_sql; EXECUTE zz_036; DEALLOCATE PREPARE zz_036;


-- ── 4. A room for every team that has none ──────────────────────────────
--
--  Named after the team. is_private = 1 because the table's own check
--  constraint says a group is always private, and this is a group: one
--  named room with a member list, not a channel with a hash.

INSERT INTO `conversation`
        (`team_id`, `kind`, `name`, `is_private`, `is_team_chat`, `created_by`)
SELECT t.`team_id`, 'group', LEFT(t.`name`, 120), 1, 1, 'SYSTEM'
  FROM `team` t
 WHERE t.`deleted_time` IS NULL
   AND NOT EXISTS (
       SELECT 1 FROM `conversation` c
        WHERE c.`team_id` = t.`team_id`
          AND c.`is_team_chat` = 1
          AND c.`deleted_time` IS NULL);


-- ── 5. Everybody in the team, in the team's chat ────────────────────────
--
--  member_key is a generated column on conversation_member, so it is not
--  written here. The unique key on (conversation_id, member_key) is what
--  makes running this twice cost nothing.

INSERT INTO `conversation_member`
        (`conversation_id`, `member_type`, `emp_id`, `client_user_id`, `added_by`)
SELECT c.`conversation_id`, tm.`member_type`, tm.`emp_id`, tm.`client_user_id`, 'SYSTEM'
  FROM `conversation` c
  JOIN `team_member` tm
    ON tm.`team_id` = c.`team_id`
   AND tm.`removed_time` IS NULL
 WHERE c.`is_team_chat` = 1
   AND c.`deleted_time` IS NULL
ON DUPLICATE KEY UPDATE `removed_time` = NULL, `removed_by` = NULL;


-- ── 6. An archived team's chat is closed ────────────────────────────────
--
--  The one write in this file that is an UPDATE, so the guard comes off
--  here and goes back on at once. Everything above is an INSERT or an
--  ALTER, which safe update mode does not touch.

SET @zz_036_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

UPDATE `conversation` c
  JOIN `team` t ON t.`team_id` = c.`team_id`
   SET c.`archived_time` = NOW(3), c.`archived_by` = 'SYSTEM'
 WHERE c.`is_team_chat` = 1
   AND c.`deleted_time` IS NULL
   AND c.`archived_time` IS NULL
   AND t.`status` = 'archived';

SET SQL_SAFE_UPDATES = @zz_036_safe;


-- ── 7. After ────────────────────────────────────────────────────────────
--
--  1. team_chats must equal teams_live from part 1.
--  2. teams_without_a_chat must be 0.
--  3. members_missing must be 0: nobody in a team is out of its chat.

SELECT COUNT(*) AS team_chats
  FROM `conversation`
 WHERE `is_team_chat` = 1 AND `deleted_time` IS NULL;

SELECT COUNT(*) AS teams_without_a_chat
  FROM `team` t
 WHERE t.`deleted_time` IS NULL
   AND NOT EXISTS (
       SELECT 1 FROM `conversation` c
        WHERE c.`team_id` = t.`team_id`
          AND c.`is_team_chat` = 1 AND c.`deleted_time` IS NULL);

SELECT COUNT(*) AS members_missing
  FROM `conversation` c
  JOIN `team_member` tm
    ON tm.`team_id` = c.`team_id` AND tm.`removed_time` IS NULL
 WHERE c.`is_team_chat` = 1 AND c.`deleted_time` IS NULL
   AND NOT EXISTS (
       SELECT 1 FROM `conversation_member` cm
        WHERE cm.`conversation_id` = c.`conversation_id`
          AND cm.`member_key` = tm.`member_key`
          AND cm.`removed_time` IS NULL);

-- The rooms themselves, to read.
SELECT c.`conversation_id`, c.`name` AS team_chat, t.`name` AS team,
       cl.`name` AS client, t.`status` AS team_status,
       (SELECT COUNT(*) FROM `conversation_member` m
         WHERE m.`conversation_id` = c.`conversation_id`
           AND m.`removed_time` IS NULL) AS members
  FROM `conversation` c
  JOIN `team` t   ON t.`team_id` = c.`team_id`
  JOIN `client` cl ON cl.`client_id` = t.`client_id`
 WHERE c.`is_team_chat` = 1 AND c.`deleted_time` IS NULL
 ORDER BY cl.`name`, t.`name`;
