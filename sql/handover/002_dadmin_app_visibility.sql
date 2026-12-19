-- ============================================================================
--  dChat handover 002: the app visibility row.
--
--  SAFE TO RUN TWICE: yes. Keyed on app_name, so a second run leaves the row
--  exactly as it is rather than resetting a mode you changed by hand.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--
--  What this does:
--  Adds dChat to the table Inside D reads for the app kill switch and the
--  maintenance banner. Without the row, dChat is invisible to the suite.
--
--  mode 'employees', not 'visitors'. dChat is invite-only and carries client
--  conversations, so it must never show on the public tile wall. Compare
--  dSlip and dTime, which are 'visitors'.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  002 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  app_visibility is a dAdmin table and is always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_002`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_002`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'app_visibility' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('002 is out of order. app_visibility is a dAdmin table and is always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_002`();
DROP PROCEDURE `zz_handover_check_002`;

INSERT INTO `app_visibility` (`app_name`, `mode`, `updated_by`, `maintenance`)
VALUES ('dChat', 'employees', 'SYSTEM', 0)
ON DUPLICATE KEY UPDATE `app_name` = `app_name`;   -- no-op on a second run

-- Check. Expect one row: dChat, employees, maintenance 0.
SELECT `app_name`, `mode`, `maintenance`, `updated_by`, `updated_time`
FROM `app_visibility`
WHERE `app_name` = 'dChat';
