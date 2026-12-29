-- ============================================================================
--  dChat handover 039: A TASK STARTS OPEN. IN PROGRESS IS SOMETHING SOMEBODY
--  DID.
--
--  SAFE TO RUN TWICE: yes. Every step reads the table first and does nothing
--  if the shape is already the one it wants. No existing row is written to,
--  so a second run cannot change anybody's data.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` from 007 needs no new grant.
--
--  NEEDS 027 FIRST, and it should go in after 038.
--
--  WHY IT EXISTS.
--
--  027 shipped three statuses - in_progress, done, cancelled - and correction
--  3 said there is no Open, because "a task is in progress from the second it
--  is assigned" and there would be nothing to start.
--
--  In use it reads wrong. Pavithran, 29 December: he assigned a task and the
--  screen said IN PROGRESS when the person it was for had not opened dChat,
--  let alone begun. The status was claiming something about somebody else's
--  work that nobody had said. He asked for Open, knowing it overrides
--  correction 3, and this file is that decision written down.
--
--  WHAT OPEN MEANS. Assigned and not started. The person it is for presses
--  Start and it becomes in_progress, which from then on means what the word
--  means: a human being said so.
--
--  NOTHING MOVES. Every task that exists today stays in_progress, which is
--  the only honest reading of a row written under the old rule: it was never
--  recorded whether anybody had started, so this file does not guess. Only
--  tasks assigned after it runs begin at Open.
--
--  OPEN IS A LIVE STATUS, like in_progress. It can be given an ETA, handed
--  on, cancelled, marked done and gone overdue, and the routes treat the two
--  together wherever the question is "is this task still alive".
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
DROP PROCEDURE IF EXISTS `zz_handover_check_039`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_039`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '039 is out of order. Run 027 first: there is no `ticket` table to change.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_039`();
DROP PROCEDURE `zz_handover_check_039`;


-- ---------------------------------------------------------------------------
--  1. The stamps check comes off first.
--
--  It names the statuses one by one, so it has to be replaced before a row
--  can hold a status it has never heard of. Taking it off first means the
--  table is never in a state where an Open row would be measured against a
--  rule that does not know the word.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_039_drop_stamps_check`;
DELIMITER $$
CREATE PROCEDURE `zz_039_drop_stamps_check`()
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA    = DATABASE()
           AND TABLE_NAME      = 'ticket'
           AND CONSTRAINT_NAME = 'ck_ticket_stamps'
           AND CONSTRAINT_TYPE = 'CHECK'
    ) THEN
        ALTER TABLE `ticket` DROP CHECK `ck_ticket_stamps`;
    END IF;
END$$
DELIMITER ;
CALL `zz_039_drop_stamps_check`();
DROP PROCEDURE `zz_039_drop_stamps_check`;


-- ---------------------------------------------------------------------------
--  2. Open joins the list, and a new task starts there.
--
--  'open' is written FIRST in the enum so the order reads as the life of a
--  task: open, in progress, done, cancelled. MySQL stores an enum by its
--  position, and MODIFY rewrites every row's stored value to match the new
--  order, so this is a table rebuild and not a label change: it is the one
--  slow statement in the file.
--
--  THE DEFAULT MOVES TO 'open'. The create route names the status itself, so
--  the default is a safety net rather than the path anything takes, but a
--  net that says in_progress would quietly put correction 3 back the first
--  time somebody wrote a row without naming one.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_039_add_open`;
DELIMITER $$
CREATE PROCEDURE `zz_039_add_open`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'ticket'
           AND COLUMN_NAME  = 'status'
           AND COLUMN_TYPE LIKE '%''open''%'
    ) THEN
        ALTER TABLE `ticket`
            MODIFY COLUMN `status` ENUM('open','in_progress','done','cancelled')
                NOT NULL DEFAULT 'open'
                COMMENT 'open: assigned, nobody has started. in_progress: the person it is for pressed Start. Overdue is not here: it is read from the ETA.';
    END IF;
END$$
DELIMITER ;
CALL `zz_039_add_open`();
DROP PROCEDURE `zz_039_add_open`;


-- ---------------------------------------------------------------------------
--  3. The stamps check goes back on, knowing all four.
--
--  The rule is unchanged in spirit: the state and its stamps cannot
--  disagree, and a done task with no done_time would make every figure on
--  the page wrong. Open is simply another status that has not finished.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_039_add_stamps_check`;
DELIMITER $$
CREATE PROCEDURE `zz_039_add_stamps_check`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA    = DATABASE()
           AND TABLE_NAME      = 'ticket'
           AND CONSTRAINT_NAME = 'ck_ticket_stamps'
           AND CONSTRAINT_TYPE = 'CHECK'
    ) THEN
        ALTER TABLE `ticket`
            ADD CONSTRAINT `ck_ticket_stamps` CHECK (
                (`status` = 'open'        AND `done_time` IS NULL) OR
                (`status` = 'in_progress' AND `done_time` IS NULL) OR
                (`status` = 'done'        AND `done_time` IS NOT NULL) OR
                (`status` = 'cancelled')
            );
    END IF;
END$$
DELIMITER ;
CALL `zz_039_add_stamps_check`();
DROP PROCEDURE `zz_039_add_stamps_check`;


-- ---------------------------------------------------------------------------
--  4. Who started it, and when.
--
--  Every other move on a task records who made it and at what moment, and
--  Start is the one the owner makes. Without the two columns "in progress"
--  would be a word with nobody behind it, which is the thing this whole
--  file exists to stop.
--
--  NULL on every task that exists today, and that is correct: nobody
--  pressed anything, because there was nothing to press.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_039_add_started`;
DELIMITER $$
CREATE PROCEDURE `zz_039_add_started`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'ticket'
           AND COLUMN_NAME  = 'started_by'
    ) THEN
        ALTER TABLE `ticket`
            ADD COLUMN `started_by` VARCHAR(40) NULL
                COMMENT 'The member key of whoever pressed Start. NULL on a task assigned before handover 039, and on one nobody has started.'
                AFTER `status`,
            ADD COLUMN `started_time` DATETIME(3) NULL
                COMMENT 'When Start was pressed. Cleared when a done task is reopened, because it goes back to open.'
                AFTER `started_by`;
    END IF;
END$$
DELIMITER ;
CALL `zz_039_add_started`();
DROP PROCEDURE `zz_039_add_started`;


-- ---------------------------------------------------------------------------
--  5. Proof.
--
--  Four statuses, the default is open, the two new columns are there, the
--  stamps check is back on, and not one existing task moved.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
        AND COLUMN_NAME = 'status'
        AND COLUMN_TYPE LIKE '%''open''%'
        AND COLUMN_DEFAULT = 'open')
        AS `open is a status and the default, must be 1`,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
        AND COLUMN_NAME IN ('started_by', 'started_time'))
        AS `the two Start columns, must be 2`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
        AND CONSTRAINT_NAME = 'ck_ticket_stamps' AND CONSTRAINT_TYPE = 'CHECK')
        AS `the stamps check is back on, must be 1`,
    (SELECT COUNT(*) FROM `ticket` WHERE `status` = 'open')
        AS `tasks sitting at open, must be 0 on a first run`,
    (SELECT COUNT(*) FROM `ticket` WHERE `status` = 'in_progress')
        AS `tasks still in progress, exactly as many as before this file`;
