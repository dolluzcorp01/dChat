-- ============================================================================
--  dChat handover 001: the per-employee access column.
--
--  SAFE TO RUN TWICE: yes. The column is added only if it is not already
--  there, so a second run reports "already present" and changes nothing.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--
--  What this does and why it matters:
--  This single column is the gate. Every dChat request and every socket event
--  checks it. Until it exists, dChat cannot let anybody in at all, because the
--  check fails closed by design.
--
--  DEFAULT 0, not 1. dChat is invite-only, so nobody has it until an admin
--  grants it on the Employee Center screen. This is deliberately unlike
--  app_dAttendance and app_dSlip, which default to 1 because every employee
--  needs them.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  001 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  employee is a dAdmin table and is always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_001`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_001`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'employee' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('001 is out of order. employee is a dAdmin table and is always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_001`();
DROP PROCEDURE `zz_handover_check_001`;

SET @col_exists := (
  SELECT COUNT(*)
  FROM `information_schema`.`COLUMNS`
  WHERE `TABLE_SCHEMA` = DATABASE()
    AND `TABLE_NAME`   = 'employee'
    AND `COLUMN_NAME`  = 'app_dChat'
);

-- Put the new column after app_dAI so the app_ columns stay together, but
-- only if that column is there. An older local copy of dadmin may predate it,
-- and a missing AFTER target would fail the whole file for a cosmetic reason.
SET @after := (
  SELECT IF(COUNT(*) > 0, ' AFTER `app_dAI`', '')
  FROM `information_schema`.`COLUMNS`
  WHERE `TABLE_SCHEMA` = DATABASE()
    AND `TABLE_NAME`   = 'employee'
    AND `COLUMN_NAME`  = 'app_dAI'
);

SET @ddl := IF(
  @col_exists = 0,
  CONCAT('ALTER TABLE `employee` ADD COLUMN `app_dChat` TINYINT(1) NOT NULL DEFAULT 0', @after),
  'DO 0'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Read this line. It tells you what happened.
SELECT IF(@col_exists = 0,
          'Added employee.app_dChat, default 0. Nobody has dChat access yet.',
          'employee.app_dChat was already present. Nothing changed.') AS result;

-- Check. Expect one row, and a granted count of 0 on a first run.
SELECT COUNT(*) AS employees_total,
       SUM(`app_dChat`) AS dchat_granted
FROM `employee`
WHERE `deleted_time` IS NULL;
