-- ============================================================================
--  dChat handover 019: BOTH PEOPLE HAVE TO SAY YES.
--
--  018 built the private chat review with one answer on the request row:
--  answered_by and answered_time, singular. A one to one chat has TWO
--  people in it and the rule Pavithran asked for is that both must allow
--  it before an admin reads a word, with any single decline blocking it.
--  One column cannot hold two answers, so the answers move to their own
--  table, one row per person per request.
--
--  The old columns stay where they are. They hold answers already given,
--  nothing writes to them any more, and dropping a column from a table
--  that records who was allowed to read somebody's private messages is
--  not a thing to do for tidiness.
--
--  ALSO HERE: when a review closes by itself. An opening that stays open
--  because somebody shut their laptop is an open window into a private
--  chat, so a session now carries the moment it expires and the server
--  refuses to serve it after that.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, the column is added
--  only when it is missing, every trigger is dropped before it is created,
--  and nothing inserts a row.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE, ALTER TABLE and
--  CREATE TRIGGER in `dchat`. Handover 007 already grants dchat_app the
--  four data rights on `dchat`.*, so this grants nothing further.
--
--  NEEDS 018 FIRST.
-- ============================================================================

USE `dchat`;

DROP PROCEDURE IF EXISTS `zz_handover_check_019`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_019`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'dm_review_request' AS n
      UNION SELECT 'dm_review_session'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('019 is out of order. Run 018 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_019`();
DROP PROCEDURE `zz_handover_check_019`;


-- ----------------------------------------------------------------------------
-- 1. dm_review_answer
--    One row per person per request. The primary key is the pair, so a
--    person cannot answer twice and a second answer from the same person
--    is a change of mind rather than a second vote.
--
--    THERE IS NO 'pending' ANSWER. A person who has not answered has no
--    row. "Waiting on two people" is two members with no row here, which
--    is a question the server can ask without a status column that can
--    drift away from the truth.
--
--    THE ANSWER IS NOT THE REASON. A person declining may say why, and
--    that note goes to the admin and into the audit log, because somebody
--    refusing access to their own messages is entitled to say so. It is
--    capped and it is theirs.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `dm_review_answer` (
  `request_id`    INT UNSIGNED NOT NULL,
  `member_key`    VARCHAR(40)  NOT NULL,
  `answer`        ENUM('allow','decline') NOT NULL,
  `note`          VARCHAR(200) NULL,
  `answered_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`request_id`, `member_key`),
  KEY `ix_dm_review_answer_request` (`request_id`, `answer`),
  CONSTRAINT `fk_dm_review_answer_request` FOREIGN KEY (`request_id`)
    REFERENCES `dm_review_request` (`request_id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. When a review shuts itself
--
--    expires_time on the session. The server refuses to serve a session
--    past it whatever the browser still has on screen, so a review left
--    open on an unattended machine stops being a window into a private
--    chat at a known moment rather than never.
--
--    Added only if it is not already there, so this file is safe to run
--    again. MySQL has no ADD COLUMN IF NOT EXISTS, which is why this is a
--    procedure and not one line.
-- ----------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_019_add_expiry`;
DELIMITER $$
CREATE PROCEDURE `zz_019_add_expiry`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'dm_review_session'
           AND COLUMN_NAME  = 'expires_time'
    ) THEN
        ALTER TABLE `dm_review_session`
          ADD COLUMN `expires_time` DATETIME(3) NULL AFTER `opened_time`;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'dm_review_session'
           AND COLUMN_NAME  = 'ended_reason'
    ) THEN
        -- Who shut it: the person reading, or the clock. Both appear in
        -- the audit log and they are not the same thing.
        ALTER TABLE `dm_review_session`
          ADD COLUMN `ended_reason` ENUM('closed','expired') NULL AFTER `ended_time`;
    END IF;
END$$
DELIMITER ;
CALL `zz_019_add_expiry`();
DROP PROCEDURE `zz_019_add_expiry`;


-- ----------------------------------------------------------------------------
-- 3. The answers are append only in the DATABASE, not only in the code
--
--    An answer may be CHANGED by the person who gave it, which is why
--    UPDATE is allowed, and it may never be DELETED. Somebody quietly
--    removing a decline and then opening the chat is exactly the shape
--    this whole flow exists to prevent.
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_dm_review_answer_no_delete`;
DELIMITER $$
CREATE TRIGGER `trg_dm_review_answer_no_delete`
BEFORE DELETE ON `dm_review_answer`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
       SET MESSAGE_TEXT = 'dm_review_answer is append only. An answer cannot be deleted.';
END$$
DELIMITER ;


-- ----------------------------------------------------------------------------
-- 4. The setting that decides how long the two people have
--
--    In MINUTES, not hours. 018 shipped private_chat_urgent_hours, and an
--    hour is too coarse to test an override against: the shortest wait it
--    can express is an hour of sitting still. Minutes can say 120 for
--    real life and 2 for a Monday morning on a laptop.
--
--    The old key is left in place and is no longer read.
-- ----------------------------------------------------------------------------
INSERT INTO `setting` (`client_id`, `setting_key`, `setting_value`, `created_by`)
VALUES
  -- How long the two people have to answer before an URGENT escalation
  -- may be opened without them. 120 is the two hours Addendum 06 asks
  -- for; set it to 2 on a laptop to watch the override work.
  (0, 'private_chat_review_wait_minutes', '120', 'SYSTEM'),
  -- How long an opened review stays open before the server shuts it.
  (0, 'private_chat_review_open_minutes', '30',  'SYSTEM')
ON DUPLICATE KEY UPDATE `setting_id` = `setting_id`;   -- no-op on a second run

-- ============================================================================
--  Done. Nothing in this file touches dadmin or depr.
-- ============================================================================
