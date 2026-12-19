-- ============================================================================
--  dChat handover 010: ONE more column on dadmin.employee, so dChat can check
--  a password at sign-in.
--
--  SAFE TO RUN TWICE: yes. A column grant on a table that already has one adds
--  to the list rather than replacing it, and re-granting is not an error.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--  You need an account that can GRANT, so root. Run 005 first.
--
--  NO SCHEMA CHANGE. One SELECT privilege on one column that already exists.
--
--  ------------------------------------------------------------------------
--  READ THIS BEFORE RUNNING IT. It is the widest grant dChat asks for, and
--  it is the only one where the honest answer is "this has a real cost".
--  ------------------------------------------------------------------------
--
--  WHAT IT IS.
--  account_pass holds the bcrypt hash of the one password an employee uses
--  for every app in the suite. Step 5 of the build is staff sign-in, the
--  approved plan says to copy dSlip's sign-in and check the password with
--  bcrypt, and that cannot be done without reading the hash. dSlip, dAdmin,
--  dAttendance and Inside D all read this column today.
--
--  WHAT IT COSTS.
--  dChat is the most exposed app in the suite. It is the only one that takes
--  messages and files from people outside the company. If dChat is ever
--  broken into, this grant means the attacker also walks away with every
--  employee's password hash, to attack offline at their leisure, and that
--  password opens every other dApp. No other grant in this handover set has
--  that shape.
--
--  WHY IT IS STILL REASONABLE.
--  The column is bcrypt, not plaintext. It is SELECT only: dChat cannot
--  change anybody's password, which is deliberate and is why dChat's "Forgot
--  password?" link sends people to the Inside D portal rather than resetting
--  the shared password itself. And four apps already hold this grant, so it
--  is the suite's existing posture rather than a new one.
--
--  THE ALTERNATIVE, IF YOU WOULD RATHER NOT RUN THIS.
--  dChat could ask dAdmin to check the password over the server-to-server
--  channel that already exists for setup calls, the same shared-key pattern
--  dForms uses. The hash would never leave dAdmin. It costs one new route on
--  the dAdmin branch, which is step 7 work and is additions only, and it
--  means dChat sends the typed password to dAdmin over the internal network
--  instead of reading a hash. Say the word and the sign-in code changes in
--  one function: everything else in step 5 already goes through a single
--  verifyPassword call for exactly this reason.
--
--  WHAT IS STILL REFUSED AFTER THIS RUNS.
--    account_pass_text  -- see the note below. Never grant this one.
--    Every write to dadmin.employee, including account_pass itself.
--    bank_account_number, ifsc_code, aadhar_number, pan_number,
--    passport_number, ctc, dob, personal_email, the home and emergency
--    addresses, internal_notes, and every other employee column.
--
--  A SEPARATE PROBLEM, REPORTED AND NOT TOUCHED.
--  dadmin.employee also has account_pass_text, which holds the SAME password
--  in plain text. dAdmin's Employee Center writes it, shows it and offers a
--  copy-to-clipboard button for it. That is dAdmin's to deal with and
--  changing it is out of scope here, but it is worth knowing that it exists,
--  because it means the bcrypt hash is not actually the weakest copy of
--  these passwords. dChat is not granted it, will never be granted it, and
--  the boundary tests fail if its name so much as appears in dChat's code.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  010 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  employee is a dAdmin table and is always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_010`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_010`()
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
        SET msg = CONCAT('010 is out of order. employee is a dAdmin table and is always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_010`();
DROP PROCEDURE `zz_handover_check_010`;

GRANT SELECT (`account_pass`) ON `dadmin`.`employee` TO 'dchat_app'@'localhost';

FLUSH PRIVILEGES;

-- ── Checks. Read all three. ────────────────────────────────────────────────

-- 1. The employee line must still be SELECT with a column list in brackets,
--    now listing twenty-three columns. If the brackets are gone, stop.
SHOW GRANTS FOR 'dchat_app'@'localhost';

-- 2. Expect exactly 23.
SELECT COUNT(*) AS granted_employee_columns
  FROM `information_schema`.`COLUMN_PRIVILEGES`
 WHERE `GRANTEE`      = "'dchat_app'@'localhost'"
   AND `TABLE_SCHEMA` = 'dadmin'
   AND `TABLE_NAME`   = 'employee';

-- 3. Expect ZERO rows. If account_pass_text appears here, revoke it at once:
--    REVOKE SELECT (`account_pass_text`) ON `dadmin`.`employee`
--      FROM 'dchat_app'@'localhost';
SELECT `COLUMN_NAME`
  FROM `information_schema`.`COLUMN_PRIVILEGES`
 WHERE `GRANTEE`      = "'dchat_app'@'localhost'"
   AND `TABLE_SCHEMA` = 'dadmin'
   AND `TABLE_NAME`   = 'employee'
   AND `COLUMN_NAME`  = 'account_pass_text';
