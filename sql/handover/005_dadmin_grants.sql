-- ============================================================================
--  dChat handover 005: column-level grants on dadmin for the dChat database
--  user.
--
--  SAFE TO RUN TWICE: yes. CREATE USER IF NOT EXISTS, and re-granting a grant
--  that is already held is not an error in MySQL.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--  You need an account that can GRANT, so root, not the dchat user.
--
--  BEFORE YOU RUN, EDIT TWO THINGS below:
--    1. The password on the CREATE USER line.
--    2. Nothing else.
--  Then put the same user and password in your .env as DB_USER and
--  DB_PASSWORD. The .env is gitignored and must stay that way.
--
--  Why column-level and not "GRANT SELECT ON dadmin.employee":
--  The employee table also holds account_pass, account_pass_text (a plaintext
--  password column), bank_account_number, ifsc_code, aadhar_number,
--  pan_number, passport_number, ctc and home addresses. dChat needs none of
--  them. Listing the eleven columns it does need means a query for a bank
--  column is refused by MySQL itself, not by code remembering to avoid it,
--  and an SQL injection that got past the parameterized queries would still
--  hit a wall. This follows dAI's approach.
--
--  Honest limit, stated rather than hidden:
--  dChat must WRITE one-time codes and device trust rows into the two shared
--  login tables, because Addendum 06 says to reuse them rather than build new
--  ones. MySQL grants cannot be scoped to "only rows where app_key = 'dChat'",
--  so those two grants are table-wide. Both tables are keyed
--  (app_key, emp_id) and every dChat query filters on app_key = 'dChat'. The
--  isolation tests cover it. Nothing else in dadmin is writable by dChat.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  005 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 001 to 004 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_005`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_005`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'employee' AS n
      UNION SELECT 'access_levels'
      UNION SELECT 'app_visibility'
      UNION SELECT 'login_app_config'
      UNION SELECT 'login_otp'
      UNION SELECT 'login_session_revoke'
      UNION SELECT 'login_2fa_trust'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('005 is out of order. Run 001 to 004 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_005`();
DROP PROCEDURE `zz_handover_check_005`;

-- Local only. 'localhost' deliberately, not '%', so this account cannot be
-- reached from another machine even if the password leaked.
CREATE USER IF NOT EXISTS 'dchat_app'@'localhost'
  IDENTIFIED BY 'CHANGE_ME_BEFORE_RUNNING';

-- 1. The employee columns dChat needs, and only those.
--    emp_id, name and mail for the people list and the message author.
--    profile image for the avatar. department and job position for the
--    people directory. emp_access_level for the role tier. active and
--    deleted_time so a leaver disappears. app_dChat for the access gate.
GRANT SELECT (
  `emp_id`,
  `emp_first_name`,
  `emp_last_name`,
  `emp_mail_id`,
  `emp_profile_img`,
  `emp_department`,
  `job_position`,
  `emp_access_level`,
  `active`,
  `deleted_time`,
  `app_dChat`
) ON `dadmin`.`employee` TO 'dchat_app'@'localhost';

-- 2. The role grid, read only.
GRANT SELECT ON `dadmin`.`access_levels`       TO 'dchat_app'@'localhost';

-- 3. The app kill switch and maintenance flag, read only.
GRANT SELECT ON `dadmin`.`app_visibility`      TO 'dchat_app'@'localhost';

-- 4. The sign-in policy for app_key 'dChat', read only. dChat never edits it;
--    the dAdmin login config screen does.
GRANT SELECT ON `dadmin`.`login_app_config`    TO 'dchat_app'@'localhost';

-- 5. The revoke list, read only. This is the table re-read every 60 seconds
--    and on every socket event to cut a revoked session.
GRANT SELECT ON `dadmin`.`login_session_revoke` TO 'dchat_app'@'localhost';

-- 6. The two tables dChat writes to. See the note at the top of this file.
GRANT SELECT, INSERT, UPDATE, DELETE ON `dadmin`.`login_otp`       TO 'dchat_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON `dadmin`.`login_2fa_trust` TO 'dchat_app'@'localhost';

FLUSH PRIVILEGES;

-- Check. Read every line. There must be no line granting anything on
-- dadmin.* as a whole, and no SELECT on the employee table without a column
-- list in brackets.
SHOW GRANTS FOR 'dchat_app'@'localhost';
