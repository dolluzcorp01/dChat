-- ============================================================================
--  dChat handover 028: ONE COLUMN, so nobody is told twice that they are late.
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
--  NEEDS 027 FIRST. It is a column on `ticket`.
--
--  WHY IT EXISTS.
--
--  Overdue is NOT a stored state and 027 says why: a task past its ETA and
--  still in progress is drawn red by whichever screen draws it, with nothing
--  running anywhere, and storing the state would mean rewriting every row in
--  the table every minute and a status that was wrong between the sweeps.
--
--  But nobody is told by a colour. Sir asked for a notification when a task
--  goes overdue, and nothing happens at 3pm unless something is watching the
--  clock. server/tickets/overdue.js watches it.
--
--  A sweep with no memory would find the same late task every five minutes
--  and tell the same two people again, and again, for as long as it stayed
--  late. That is how a notification becomes the one people switch off. So
--  the sweep marks each task as it tells, and the mark is this column.
--
--  IT IS CLEARED, NOT KEPT, when the ETA moves or a done task is reopened.
--  A task given a new date and then missed again is a new thing to say, and
--  the routes in Tickets_server.js set it back to NULL for exactly that
--  reason. The column is a note about one telling, not a permanent label.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a guard
--  off around statements that do not need it is how a session ends up
--  unguarded. Every existing ticket keeps NULL and will be told once, at the
--  next sweep, if it is already late - which is correct: nobody has been
--  told yet.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_028`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_028`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '028 is out of order. Run 027 first: there is no `ticket` table to add a column to.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_028`();
DROP PROCEDURE `zz_handover_check_028`;


-- ---------------------------------------------------------------------------
--  1. The column.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_028_add_overdue_told`;
DELIMITER $$
CREATE PROCEDURE `zz_028_add_overdue_told`()
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'ticket'
           AND COLUMN_NAME  = 'overdue_told_time'
    ) THEN
        ALTER TABLE `ticket`
            ADD COLUMN `overdue_told_time` DATETIME(3) NULL
                COMMENT 'The overdue sweep told the people on this task, once. Cleared when the ETA moves or it is reopened, because a new date missed again is a new thing to say.'
                AFTER `reopened_count`;
    END IF;

    -- The sweep reads (status, eta_ms) from the index 027 made and then
    -- tests this column on what comes back, which is a small set. An index
    -- of its own would cost a write on every task change to save a scan of
    -- the few rows that are already late, so there is not one.
END$$
DELIMITER ;
CALL `zz_028_add_overdue_told`();
DROP PROCEDURE `zz_028_add_overdue_told`;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The column must be there and nullable, and no row may carry a time:
--  nothing in this file told anybody anything.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'ticket'
        AND COLUMN_NAME  = 'overdue_told_time'
        AND IS_NULLABLE  = 'YES')
        AS `column there and nullable, must be 1`,
    (SELECT COUNT(*) FROM `ticket` WHERE `overdue_told_time` IS NOT NULL)
        AS `tasks already told about, must be 0 on a first run`,
    (SELECT COUNT(*) FROM `ticket`
      WHERE `status` = 'in_progress' AND `eta_ms` < UNIX_TIMESTAMP(NOW(3)) * 1000)
        AS `tasks already late, which the next sweep will tell about once`;
