-- ============================================================================
--  dChat handover 031: ONE COLUMN, so nobody is emailed twice about the same
--  unread message.
--
--  SAFE TO RUN TWICE: yes. The column is added only if it is not already
--  there, and nothing here writes to a row. A second run adds nothing and
--  destroys nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  from 007, so the new column is covered the moment it exists and this
--  file grants nothing further.
--
--  NEEDS 012 FIRST. It is a column on `conversation_member`.
--
--  WHY IT EXISTS.
--
--  F1 page 6 offers "Email me if a mention or DM is unread for 15 min". The
--  dot on the rail is enough while dChat is open; the email is for the hour
--  somebody is not looking at it. Something has to watch the clock for that,
--  and server/scheduled/unread.js does.
--
--  A sweep with no memory would find the same unread message every few
--  minutes and send the same email again, and again, until the person read
--  it. That is how an email becomes the one people filter away. So the sweep
--  marks what it has told each person about, and the mark is this column: the
--  highest message id they have been emailed about in this conversation.
--
--  A MESSAGE ID, NOT A TIME, and deliberately. A time would say "told at
--  4:15" and say nothing about what was unread then, so a message that
--  arrived at 4:16 would be silently covered by it. An id answers the only
--  question the sweep asks: is there anything here newer than what I already
--  mentioned? Reading the conversation does not clear it and does not need
--  to - once the unread count is zero there is nothing to tell, and the next
--  message is a higher id than the mark.
--
--  THE EMAIL ITSELF CARRIES NOTHING. Not the words, not the sender, not the
--  room: only "You have an update, open dChat", as the privacy rule in
--  CLAUDE.md requires. This column is why it is sent once.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a guard
--  off around statements that do not need it is how a session ends up
--  unguarded. Every existing membership keeps NULL, which reads as "never
--  told", and the first sweep after this runs may email somebody about a
--  message that has been sitting unread for a week. That is correct: nobody
--  has been told yet.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_031`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_031`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversation_member'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '031 is out of order. Run 012 first: there is no `conversation_member` table to add a column to.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_031`();
DROP PROCEDURE `zz_handover_check_031`;


-- ---------------------------------------------------------------------------
--  1. The column.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_031_add_unread_told`;
DELIMITER $$
CREATE PROCEDURE `zz_031_add_unread_told`()
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'conversation_member'
           AND COLUMN_NAME  = 'unread_told_message_id'
    ) THEN
        ALTER TABLE `conversation_member`
            ADD COLUMN `unread_told_message_id` BIGINT UNSIGNED NULL
                COMMENT 'The highest message id this person has already been emailed about as unread here. An id, not a time, so a message that arrived a minute after the email is still told about.'
                AFTER `last_read_message_id`;
    END IF;

    -- NO INDEX, and the reason is the shape of the sweep. It walks the
    -- memberships that already have something unread, which the existing
    -- key on (conversation_id, member) finds, and then tests this column on
    -- the handful that come back. An index here would cost a write on every
    -- email sent to save a test on a small set.

    -- NO FOREIGN KEY to `message` either, also deliberately. This is a
    -- high-water mark, not a reference: a message deleted for everyone must
    -- not drag the mark back down and let the same email go out twice.
END$$
DELIMITER ;
CALL `zz_031_add_unread_told`();
DROP PROCEDURE `zz_031_add_unread_told`;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The column must be there, nullable, and the same type as the column it
--  is compared against. No row may carry a value: nothing in this file told
--  anybody anything.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'conversation_member'
        AND COLUMN_NAME  = 'unread_told_message_id'
        AND IS_NULLABLE  = 'YES')
        AS `column there and nullable, must be 1`,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'conversation_member'
        AND COLUMN_NAME  IN ('last_read_message_id', 'unread_told_message_id')
        AND COLUMN_TYPE  = 'bigint unsigned')
        AS `both marks are bigint unsigned, must be 2`,
    (SELECT COUNT(*) FROM `conversation_member` WHERE `unread_told_message_id` IS NOT NULL)
        AS `memberships already emailed about, must be 0 on a first run`;
