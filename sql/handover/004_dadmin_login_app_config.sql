-- ============================================================================
--  dChat handover 004: the sign-in policy row.
--
--  SAFE TO RUN TWICE: yes. Keyed on app_key, and a second run is a no-op, so
--  a policy you later tune on the login config screen is not reset.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--
--  What this does:
--  Adds dChat to the shared per-app sign-in policy table that dSlip,
--  dAttendance and Inside D already use.
--
--  two_factor_enabled = 1. READ THIS BEFORE RUNNING.
--  Every other app in the table has it set to 0. dChat is the exception on
--  purpose: it carries client conversations and is being built HIPAA-ready,
--  so a password alone is not enough. The cost is that every employee gets an
--  emailed code on a new device, held for trust_days afterwards.
--  If you would rather match the rest of the suite for now, change the 1 to a
--  0 on the line below before running. It can also be changed later on the
--  login config screen without touching SQL.
--
--  trust_days = 7, not the table default of 14. A shorter trust window than
--  the rest of the suite, for the same reason.
--
--  rotate_seconds = 3 matches every other app. This is the login banner
--  rotation and has nothing to do with sessions.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  004 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  login_app_config is a dAdmin table and is always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_004`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_004`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'login_app_config' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('004 is out of order. login_app_config is a dAdmin table and is always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_004`();
DROP PROCEDURE `zz_handover_check_004`;

INSERT INTO `login_app_config`
  (`app_key`, `rotate_seconds`, `two_factor_enabled`, `trust_days`,
   `panel_stats`, `edited_by`)
VALUES
  ('dChat', 3, 1, 7,
   JSON_ARRAY(
     JSON_OBJECT('label', 'people in a group', 'value', '12'),
     JSON_OBJECT('label', 'minutes to cut access', 'value', '1'),
     JSON_OBJECT('label', 'message content in email', 'value', '0')
   ),
   'SYSTEM')
ON DUPLICATE KEY UPDATE `app_key` = `app_key`;   -- no-op on a second run

-- Check. Expect one row: dChat, 3, 1, 7.
SELECT `app_key`, `rotate_seconds`, `two_factor_enabled`, `trust_days`, `edited_time`
FROM `login_app_config`
WHERE `app_key` = 'dChat';
