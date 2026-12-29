-- ============================================================================
--  dChat handover 038: A TASK NO LONGER HAS TO CARRY A DEADLINE.
--
--  SAFE TO RUN TWICE: yes. Every step looks at the table first and does
--  nothing if the shape is already the one it wants. No row is written, so
--  a second run cannot change anybody's data.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` from 007 needs no new grant: the columns
--  it already reads and writes are the same columns, only nullable.
--
--  NEEDS 027 FIRST. It changes the `ticket` table that 027 creates.
--
--  WHY IT EXISTS.
--
--  027 made the ETA part of what a task IS: `eta_ms` and `eta_zone` were
--  NOT NULL and `ck_ticket_eta` insisted the moment was a real one. That
--  was right when the only way to make a task was the New task form, where
--  somebody was already filling a form and a date was one more box.
--
--  Pavithran asked on 29 December for a task to be something you can make
--  out of a line you just typed in a chat, without leaving the chat and
--  without answering any questions. Most of those tasks have no deadline at
--  all - they are "remember this" - and a form that demands one turns a two
--  second action back into a form.
--
--  So the ETA becomes OPTIONAL: a task may have one, and it may not.
--  A task with no ETA is never late, is never counted as overdue, and is
--  never told about by the overdue sweep. An ETA can be set later, from the
--  task itself, at which point it behaves exactly as it always has.
--
--  WHAT STAYS. The floor from 027 stays, for a task that DOES carry an ETA:
--  a value below 1000000000000 is still a date typed in seconds by mistake,
--  which would land in 1970 and read as overdue forever. The new check says
--  "no ETA, or a real one", not "anything".
--
--  NOTHING IS LOST. Every task that exists today keeps its ETA. This file
--  only widens what is allowed, and widening cannot invalidate a row.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a
--  guard off around statements that do not need it is how a session ends up
--  unguarded.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_038`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_038`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '038 is out of order. Run 027 first: there is no `ticket` table to change.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_038`();
DROP PROCEDURE `zz_handover_check_038`;


-- ---------------------------------------------------------------------------
--  1. The check comes off FIRST.
--
--  The order matters. `ck_ticket_eta` reads `eta_ms > 1000000000000`, and
--  in MySQL a check on a NULL column passes when the value is NULL - but
--  the column cannot hold NULL yet, so the check has to be replaced anyway
--  to say plainly what is now allowed. Dropping it before the column is
--  widened means the table is never in a state where a NULL would be
--  measured against the old rule.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_038_drop_old_eta_check`;
DELIMITER $$
CREATE PROCEDURE `zz_038_drop_old_eta_check`()
BEGIN
    IF EXISTS (
        SELECT 1
          FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA    = DATABASE()
           AND TABLE_NAME      = 'ticket'
           AND CONSTRAINT_NAME = 'ck_ticket_eta'
           AND CONSTRAINT_TYPE = 'CHECK'
    ) THEN
        ALTER TABLE `ticket` DROP CHECK `ck_ticket_eta`;
    END IF;
END$$
DELIMITER ;
CALL `zz_038_drop_old_eta_check`();
DROP PROCEDURE `zz_038_drop_old_eta_check`;


-- ---------------------------------------------------------------------------
--  2. The two ETA columns become nullable.
--
--  `eta_zone` goes with `eta_ms`: the zone exists only to say which wall
--  clock the moment was typed on, so a task with no moment has no zone to
--  record. They are always set together and always cleared together.
--
--  MODIFY rewrites the column definition, so the comment is restated here
--  rather than lost. Each one is guarded by its own IS_NULLABLE test, so
--  running the file again does no work at all.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_038_widen_eta`;
DELIMITER $$
CREATE PROCEDURE `zz_038_widen_eta`()
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'ticket'
           AND COLUMN_NAME  = 'eta_ms'
           AND IS_NULLABLE  = 'NO'
    ) THEN
        ALTER TABLE `ticket`
            MODIFY COLUMN `eta_ms` BIGINT NULL
                COMMENT 'When the task is due, in milliseconds. NULL means no deadline: a task made from a line of chat usually has none, and one with none is never late.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'ticket'
           AND COLUMN_NAME  = 'eta_zone'
           AND IS_NULLABLE  = 'NO'
    ) THEN
        ALTER TABLE `ticket`
            MODIFY COLUMN `eta_zone` VARCHAR(64) NULL
                COMMENT 'The zone the ETA was typed in. NULL exactly when eta_ms is NULL: no moment, no wall clock to remember.';
    END IF;
END$$
DELIMITER ;
CALL `zz_038_widen_eta`();
DROP PROCEDURE `zz_038_widen_eta`;


-- ---------------------------------------------------------------------------
--  3. The new check goes back on.
--
--  Two rules, and they are the whole of what an ETA may be:
--
--    - no ETA at all, or a moment above the 1970 floor from 027;
--    - the moment and its zone are both there or both absent, because a
--      zone with no moment means nothing and a moment with no zone cannot
--      be drawn on anybody's clock.
--
--  Kept as ONE constraint under the old name so that a later reader
--  comparing this table to 027 finds `ck_ticket_eta` where 027 left it,
--  saying a wider thing.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_038_add_new_eta_check`;
DELIMITER $$
CREATE PROCEDURE `zz_038_add_new_eta_check`()
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA    = DATABASE()
           AND TABLE_NAME      = 'ticket'
           AND CONSTRAINT_NAME = 'ck_ticket_eta'
           AND CONSTRAINT_TYPE = 'CHECK'
    ) THEN
        ALTER TABLE `ticket`
            ADD CONSTRAINT `ck_ticket_eta` CHECK (
                (`eta_ms` IS NULL AND `eta_zone` IS NULL)
                OR
                (`eta_ms` > 1000000000000 AND `eta_zone` IS NOT NULL)
            );
    END IF;
END$$
DELIMITER ;
CALL `zz_038_add_new_eta_check`();
DROP PROCEDURE `zz_038_add_new_eta_check`;


-- ---------------------------------------------------------------------------
--  4. Proof.
--
--  Both columns nullable, the check back on under its old name, and every
--  task that had an ETA before this file still has it.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
        AND COLUMN_NAME IN ('eta_ms', 'eta_zone')
        AND IS_NULLABLE  = 'YES')
        AS `eta columns nullable, must be 2`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket'
        AND CONSTRAINT_NAME = 'ck_ticket_eta' AND CONSTRAINT_TYPE = 'CHECK')
        AS `the eta check is back on, must be 1`,
    (SELECT COUNT(*) FROM `ticket` WHERE `eta_ms` IS NOT NULL)
        AS `tasks that still carry an ETA, unchanged by this file`,
    (SELECT COUNT(*) FROM `ticket` WHERE `eta_ms` IS NULL)
        AS `tasks with no deadline, must be 0 on a first run`;
