-- ============================================================================
--  dChat handover 009: let dChat read the per-employee app access columns,
--  so the Apps launcher can show the apps a person can actually open.
--
--  SAFE TO RUN TWICE: yes. Re-granting a grant already held is not an error,
--  and a column grant on a table that already has one ADDS to the column
--  list rather than replacing it. So this file widens 005 by eleven columns
--  and takes nothing away. Running it twice changes nothing the second time.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--  You need an account that can GRANT, so root, not the dchat user.
--  RUN 005 FIRST: that is where the dchat_app account is created.
--
--  NO SCHEMA CHANGE IN THIS FILE. Not one CREATE, ALTER, INSERT, UPDATE or
--  DELETE. It is eleven SELECT privileges on columns that already exist.
--
--  WHY THIS IS NEEDED.
--  dChat's left rail has an Apps item: the launcher that opens the other
--  dApps. Handover 005 granted dChat app_dChat and no other app_* column,
--  which was the right default and turned out to be one column short. Without
--  these, dChat can tell which apps are not hidden, but not which ones THIS
--  person has been given. The tiles would then say "open dSlip" to somebody
--  who has no dSlip, and the only thing that would tell them otherwise is a
--  sign-in wall after they clicked. Nothing leaked either way, because every
--  app gates itself, but it is a poor thing to ship on purpose.
--
--  WHY ONLY THESE ELEVEN, AND WHY IT IS A SMALL ASK.
--  Each column is one bit: does this employee have this app, yes or no. There
--  is no pay, no bank detail, no document number, no address, no password and
--  no personal contact detail in any of them. The same eleven bits are
--  already shown to every employee by the Inside D portal launcher, which
--  decides which tiles to draw from exactly this data. So this grant does not
--  make dChat privy to anything an employee cannot already see about
--  themselves, and the dAdmin Access Center remains the only place any of it
--  can be changed. dChat gets SELECT. Nothing here is writable by dChat.
--
--  WHAT IS STILL REFUSED AFTER THIS FILE RUNS, unchanged:
--    account_pass, account_pass_text, bank_name, bank_account_number,
--    ifsc_code, aadhar_number, pan_number, passport_number, ctc, dob,
--    personal_email, emp_mobile_no, the home and emergency addresses,
--    internal_notes, resume paths, and every other employee column.
--    Every write to dadmin.employee. Every table in dadmin other than the
--    seven named in 005.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  009 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 001 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_009`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_009`()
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
        SET msg = CONCAT('009 is out of order. Run 001 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_009`();
DROP PROCEDURE `zz_handover_check_009`;

-- The eleven per-employee app switches. app_dChat is already granted by 005
-- and is deliberately not repeated here, so that file stays the one place
-- dChat's own access column is granted.
--
-- Note the spelling of app_dForm: singular in the database, although the app
-- is called dForms. That is how dAdmin's own access gate spells it too.
GRANT SELECT (
  `app_dAdmin`,
  `app_dAssist`,
  `app_dBug`,
  `app_dForm`,
  `app_dTime`,
  `app_dSlip`,
  `app_dEpr`,
  `app_dSpr`,
  `app_dNews`,
  `app_dAttendance`,
  `app_dAI`
) ON `dadmin`.`employee` TO 'dchat_app'@'localhost';

FLUSH PRIVILEGES;

-- ── Checks. Read all three. ────────────────────────────────────────────────

-- 1. The employee line must still be a SELECT with a column list in brackets,
--    now listing twenty-two columns rather than eleven. If you see a bare
--    "GRANT SELECT ON `dadmin`.`employee`" with no brackets, stop: something
--    has granted the whole table and every limit above is gone.
SHOW GRANTS FOR 'dchat_app'@'localhost';

-- 2. Count the granted columns on the employee table. Expect exactly 22.
SELECT COUNT(*) AS granted_employee_columns
  FROM `information_schema`.`COLUMN_PRIVILEGES`
 WHERE `GRANTEE`    = "'dchat_app'@'localhost'"
   AND `TABLE_SCHEMA` = 'dadmin'
   AND `TABLE_NAME`   = 'employee';

-- 3. And that not one of them is a privilege other than SELECT. Expect one
--    row, saying SELECT.
SELECT DISTINCT `PRIVILEGE_TYPE`
  FROM `information_schema`.`COLUMN_PRIVILEGES`
 WHERE `GRANTEE`    = "'dchat_app'@'localhost'"
   AND `TABLE_SCHEMA` = 'dadmin'
   AND `TABLE_NAME`   = 'employee';
