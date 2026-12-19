-- ============================================================================
--  016. THE FILES PAGE: one index, nothing else.
--
--  Run as the dchat_app account, or as root. Safe to run twice: the
--  statement checks for itself first, so a second run changes nothing.
--
--  WHY THIS FILE EXISTS. The Files screen asks one question over and over:
--  "the files in these conversations, newest first, forty at a time". The
--  table has an index for finding a message's attachments and one for the
--  sweeper's unclaimed rows, and neither of those helps with that question.
--  Without this index the answer is a scan of every attachment row in the
--  database, sorted, on every page load and every keystroke of a name
--  search.
--
--  WHY THESE COLUMNS, IN THIS ORDER. conversation_id first because that is
--  the wall: the query never looks outside the viewer's conversations, so
--  narrowing by it first is what makes the rest small. attachment_id
--  second, descending in the query, because paging is by id rather than by
--  offset and newest-first is the only order this screen has.
--
--  NO DATA IS CHANGED. No column is added, no row is touched. An index can
--  be dropped again with no consequence beyond the page getting slower.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  016 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 012 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_016`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_016`()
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
        SET msg = CONCAT('016 is out of order. Run 012 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_016`();
DROP PROCEDURE `zz_handover_check_016`;

SET @sql := (
  SELECT IF(
    (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = 'dchat' AND TABLE_NAME = 'message_attachment'
        AND INDEX_NAME = 'ix_attachment_conversation') = 0,
    'ALTER TABLE `message_attachment`
       ADD KEY `ix_attachment_conversation` (`conversation_id`, `attachment_id`)',
    'DO 0'
  )
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;


-- ----------------------------------------------------------------------------
--  Check. Expect ix_attachment_conversation over conversation_id then
--  attachment_id, beside the two indexes that were already there.
-- ----------------------------------------------------------------------------
SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = 'dchat'
   AND TABLE_NAME = 'message_attachment'
   AND INDEX_NAME = 'ix_attachment_conversation'
 ORDER BY SEQ_IN_INDEX;
