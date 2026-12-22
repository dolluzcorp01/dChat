-- ============================================================================
--  015. ATTACHMENTS: let a file exist before the message it belongs to.
--
--  Run as the dchat_app account, or as root. Safe to run twice: every
--  statement checks for itself first, so a second run changes nothing.
--
--  WHY THIS FILE EXISTS. message_attachment, as 012 shipped it, requires a
--  message_id. That is right for a stored file and wrong for an arriving
--  one. A person picks three files and starts typing; the files upload at
--  once, with a progress bar and a cancel, and the message is not written
--  until they press Send. There has to be somewhere for those bytes to be
--  recorded in the minute between.
--
--  The alternative was a second table holding the same ten columns. One
--  table and a nullable message_id means a file has one row for its whole
--  life, one place to look when something is wrong, and no window where it
--  is being copied from one table to another.
--
--  A ROW IN THIS TABLE IS IN ONE OF THREE STATES:
--    message_id IS NULL, claimed_time IS NULL  - uploaded, not sent yet.
--    message_id IS NOT NULL                    - attached to a message.
--    deleted_time IS NOT NULL                  - gone; the bytes too.
--  An unclaimed row older than a few hours is somebody who closed the tab.
--  The sweeper deletes the row AND the bytes. Nothing serves an unclaimed
--  row to anybody but the person who uploaded it.
--
--  conversation_id IS RECORDED AT UPLOAD AND CHECKED AGAIN AT SEND. A file
--  uploaded for one conversation cannot be attached to another, even by its
--  own uploader, even with the right id. The check at send time is the one
--  that matters; this column is what it checks against.
--
--  After this file the dchat database has 27 tables, unchanged: this file
--  creates none.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  015 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 012 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_015`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_015`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'message_attachment' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('015 is out of order. Run 012 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_015`();
DROP PROCEDURE `zz_handover_check_015`;

-- ----------------------------------------------------------------------------
--  1. message_id becomes nullable.
--     The foreign key stays. MySQL allows NULL in a foreign key column and
--     does not check the constraint for NULL, which is exactly the
--     behaviour wanted: an unclaimed file points at no message and is still
--     refused if it ever points at a message that does not exist.
-- ----------------------------------------------------------------------------
SET @sql := (
  SELECT IF(
    (SELECT IS_NULLABLE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = 'dchat' AND TABLE_NAME = 'message_attachment'
        AND COLUMN_NAME = 'message_id') = 'NO',
    'ALTER TABLE `message_attachment` MODIFY `message_id` BIGINT UNSIGNED NULL',
    'DO 0'
  )
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- ----------------------------------------------------------------------------
--  2. The three columns that describe an arriving file.
--
--     uploaded_by is a member key, the same 'e:DZIND002' / 'c:41' shape
--     every other table uses, written by the application rather than
--     generated, because at upload time there is no message row to generate
--     it from.
-- ----------------------------------------------------------------------------
SET @sql := (
  SELECT IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = 'dchat' AND TABLE_NAME = 'message_attachment'
        AND COLUMN_NAME = 'conversation_id') = 0,
    'ALTER TABLE `message_attachment`
       ADD COLUMN `conversation_id` BIGINT UNSIGNED NULL AFTER `message_id`,
       ADD COLUMN `uploaded_by`     VARCHAR(40) NULL AFTER `conversation_id`,
       ADD COLUMN `claimed_time`    DATETIME(3) NULL AFTER `created_time`',
    'DO 0'
  )
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- ----------------------------------------------------------------------------
--  3. The index the sweeper and the upload list both read.
--     "What has this person uploaded and not sent", and "what has nobody
--     sent since yesterday", are the same two columns.
-- ----------------------------------------------------------------------------
SET @sql := (
  SELECT IF(
    (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = 'dchat' AND TABLE_NAME = 'message_attachment'
        AND INDEX_NAME = 'ix_attachment_pending') = 0,
    'ALTER TABLE `message_attachment`
       ADD KEY `ix_attachment_pending` (`uploaded_by`, `claimed_time`, `created_time`)',
    'DO 0'
  )
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- ----------------------------------------------------------------------------
--  4. Rows that already exist, if any, are attached files from before this
--     change. They are claimed by definition: they have a message.
--
--  SAFE UPDATE MODE. This file has already been run, so the two lines
--  around the UPDATE change nothing for anybody who ran it. They are here
--  for the next person who builds this database from 001: Workbench runs
--  with SQL_SAFE_UPDATES on and refuses an UPDATE whose WHERE does not use
--  a key, with error 1175, and this WHERE is two IS NULL checks. Handover
--  021 hit the same thing on 22 December and stopped halfway. The guard is
--  restored to WHAT IT WAS, never to a plain 1.
-- ----------------------------------------------------------------------------
SET @zz_015_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

UPDATE `message_attachment` a
   JOIN `message` m ON m.`message_id` = a.`message_id`
   SET a.`conversation_id` = m.`conversation_id`,
       a.`uploaded_by`     = m.`sender_key`,
       a.`claimed_time`    = a.`created_time`
 WHERE a.`message_id` IS NOT NULL
   AND a.`conversation_id` IS NULL;

SET SQL_SAFE_UPDATES = @zz_015_safe;


-- ----------------------------------------------------------------------------
--  Check. Expect message_id YES, and the three new columns present.
-- ----------------------------------------------------------------------------
SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_TYPE
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'dchat'
   AND TABLE_NAME = 'message_attachment'
   AND COLUMN_NAME IN ('message_id', 'conversation_id', 'uploaded_by', 'claimed_time')
 ORDER BY ORDINAL_POSITION;
