-- ============================================================================
--  dChat handover 025: let dChat read employee.reporting_manager, so a
--  resource escalation can also reach the manager of each person it names.
--
--  SAFE TO RUN TWICE: yes. Re-granting a grant already held is not an error,
--  and a column grant on a table that already has one ADDS to the column
--  list rather than replacing it. So this file widens 005 and 009 by ONE
--  column and takes nothing away. Running it twice changes nothing.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--  You need an account that can GRANT, so root, not the dchat user.
--  RUN 005 FIRST: that is where the dchat_app account is created.
--
--  NO SCHEMA CHANGE IN THIS FILE. Not one CREATE, ALTER, INSERT, UPDATE or
--  DELETE. It is one SELECT privilege on a column that already exists.
--
--  WHY THIS IS NEEDED.
--  R3b: when somebody raises a resource escalation and names the Dolluz
--  people it is about, the escalation also goes to each of those people's
--  current manager. Sir's rule, and it is the only part of the audience
--  dChat cannot work out from its own database: who reports to whom lives
--  in dAdmin and nowhere else.
--
--  Read at RAISE TIME and written into dchat.escalation_audience, so the
--  escalation records the manager who was in post when it was raised and
--  does not silently change hands when somebody is reassigned months later.
--  A person with no manager recorded is SKIPPED, which is why this column
--  being NULL is an ordinary answer and not an error.
--
--  WHY THIS IS A SMALL ASK.
--  reporting_manager holds one employee id and nothing else. It carries no
--  pay, no bank detail, no document number, no address and no personal
--  contact detail. Every employee can already see their own manager in
--  dAdmin and in the performance review app, and an org chart is not a
--  secret inside the company. dChat gets SELECT only: who reports to whom
--  stays dAdmin's to change, and dChat cannot write one character of it.
--
--  WHAT IS STILL REFUSED AFTER THIS FILE RUNS, unchanged:
--    account_pass_text, bank_name, bank_account_number, ifsc_code,
--    aadhar_number, pan_number, passport_number, ctc, dob, personal_email,
--    emp_mobile_no, the home and emergency addresses, internal_notes,
--    resume paths, and every other employee column. Every write to
--    dadmin.employee. Every table in dadmin other than the seven named
--    in 005.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  025 needs the employee table and the column it grants on. Both are
--  checked, because the error MySQL gives for granting on a column that is
--  not there does not say which handover you skipped.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_025`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_025`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'employee'
    ) THEN
        SIGNAL SQLSTATE '45000'
          SET MESSAGE_TEXT = '025 is out of order. Run 001 first. Missing: employee';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'employee'
           AND COLUMN_NAME  = 'reporting_manager'
    ) THEN
        SIGNAL SQLSTATE '45000'
          SET MESSAGE_TEXT = '025 cannot grant on employee.reporting_manager: the column is not there.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_025`();
DROP PROCEDURE `zz_handover_check_025`;

-- One column. See the header for what it holds and what it does not.
GRANT SELECT (
  `reporting_manager`
) ON `dadmin`.`employee` TO 'dchat_app'@'localhost';

FLUSH PRIVILEGES;

-- ── Checks. Read both. ─────────────────────────────────────────────────────

-- 1. The employee line must still be a SELECT with a column list in
--    brackets, now listing twenty-three columns rather than twenty-two. If
--    you see a bare "GRANT SELECT ON `dadmin`.`employee`" with no brackets,
--    stop: something has granted the whole table and every limit above is
--    gone.
SHOW GRANTS FOR 'dchat_app'@'localhost';

-- 2. reporting_manager must be in the column privileges, and the columns
--    this file does NOT grant must still be absent from that list.
SELECT `COLUMN_NAME`, `PRIVILEGE_TYPE`
  FROM `information_schema`.`COLUMN_PRIVILEGES`
 WHERE `GRANTEE`    = "'dchat_app'@'localhost'"
   AND `TABLE_SCHEMA` = 'dadmin'
   AND `TABLE_NAME`   = 'employee'
 ORDER BY `COLUMN_NAME`;
