-- ============================================================================
--  dChat handover 030: ONE COLUMN, so a task can leave a card in the chat.
--
--  SAFE TO RUN TWICE: yes. The column and its key are added only if they are
--  not already there, and nothing here writes to a row. A second run adds
--  nothing and destroys nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  from 007, so the new column is covered the moment it exists and this file
--  grants nothing further.
--
--  NEEDS 012 AND 027 FIRST. It is a column on `message` pointing at `ticket`.
--
--  WHY IT EXISTS.
--
--  Sir asked that assigning a task drop a small card into the direct message
--  between the two people: the task's id, who it is for, and its status,
--  with the status keeping itself up to date and a click opening the task.
--  No direct message between them, no card.
--
--  THE CARD IS A MESSAGE, not a thing drawn beside the messages. It happened
--  at a moment, in a conversation, between two people, and that is what a
--  message is. Anything else would mean a second ordering to keep in step
--  with the first, and a card floating at the top of a chat from a task
--  somebody assigned in March.
--
--  SO THE CARD IS A ROW IN `message` with kind 'system', no words, and this
--  column pointing at the task. The screen sees the column and draws a card
--  instead of a line of text; anything that does not know about cards sees a
--  system message with nothing in it, which is what it is.
--
--  THE STATUS IS NOT COPIED INTO IT. The card holds the task's id and
--  nothing else about the task, so a card can never disagree with the task
--  it names. The screen reads the status with the message and moves it when
--  the socket says the task moved.
--
--  NOT NULL FOR EVERY MESSAGE THAT EXISTS TODAY. The column is nullable and
--  every one of the millions of ordinary messages keeps NULL, which is what
--  "this is not a task card" means.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a guard
--  off around statements that do not need it is how a session ends up
--  unguarded.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_030`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_030`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '030 is out of order. Run 012 first: there is no `message` table to add a column to.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '030 is out of order. Run 027 first: there is no `ticket` table for a card to point at.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_030`();
DROP PROCEDURE `zz_handover_check_030`;


-- ---------------------------------------------------------------------------
--  1. The column, its key and its foreign key.
--
--  THE TYPE IS COPIED FROM 027, not guessed: `ticket`.`ticket_id` is
--  INT UNSIGNED. A foreign key whose column differs in type, width or
--  signedness is refused with error 3780 and the whole statement fails,
--  which is exactly how 027 went wrong the first time it was run.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_030_add_ticket_card`;
DELIMITER $$
CREATE PROCEDURE `zz_030_add_ticket_card`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message'
           AND COLUMN_NAME  = 'ticket_id'
    ) THEN
        ALTER TABLE `message`
            ADD COLUMN `ticket_id` INT UNSIGNED NULL
                COMMENT 'Set on a kind=system message that is a task card. NULL on every ordinary message, which is what "not a card" means.'
                AFTER `forwarded_from_id`;
    END IF;

    -- The card for one task, which is how the server finds out whether a
    -- task already has one before dropping a second.
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message'
           AND INDEX_NAME   = 'ix_message_ticket'
    ) THEN
        ALTER TABLE `message`
            ADD KEY `ix_message_ticket` (`ticket_id`);
    END IF;

    -- A card that named a task which did not exist would be a card with
    -- nothing to open. Tasks are never deleted - cancel is the way out - so
    -- this key costs nothing and refuses nothing anybody would want to do.
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA   = DATABASE()
           AND TABLE_NAME     = 'message'
           AND CONSTRAINT_NAME = 'fk_message_ticket'
    ) THEN
        ALTER TABLE `message`
            ADD CONSTRAINT `fk_message_ticket` FOREIGN KEY (`ticket_id`)
                REFERENCES `ticket` (`ticket_id`);
    END IF;
END$$
DELIMITER ;
CALL `zz_030_add_ticket_card`();
DROP PROCEDURE `zz_030_add_ticket_card`;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The column must be there and nullable, the key and the foreign key must
--  exist, and no message may already claim to be a card.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'message'
        AND COLUMN_NAME  = 'ticket_id'
        AND IS_NULLABLE  = 'YES'
        AND COLUMN_TYPE  = 'int unsigned')
        AS `column there, nullable, int unsigned, must be 1`,
    (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'message'
        AND INDEX_NAME   = 'ix_message_ticket')
        AS `index there, must be 1 or more`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA    = DATABASE()
        AND TABLE_NAME      = 'message'
        AND CONSTRAINT_NAME = 'fk_message_ticket')
        AS `foreign key there, must be 1`,
    (SELECT COUNT(*) FROM `message` WHERE `ticket_id` IS NOT NULL)
        AS `task cards in the chat, must be 0 on a first run`;
