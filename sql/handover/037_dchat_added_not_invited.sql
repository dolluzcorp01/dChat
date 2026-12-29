-- ----------------------------------------------------------------------------
--  037  ADDED IS NOT INVITED
--
--  RUN AS: root, or any account that may ALTER and CREATE in `dchat`.
--  DATABASE: dchat. Nothing in dadmin or depr is touched.
--  SAFE TO RUN TWICE: yes. The column is re-declared to the same shape and
--  the table is created only if it is missing. No row is changed, so there
--  is no UPDATE and no DELETE in this file and safe update mode is left
--  exactly as it was found.
--
--  WHAT THIS IS FOR.
--  Until now, adding a client user and inviting them were the same act:
--  Configure Clients created the person AND emailed them a link in one
--  click. Pavithran split the two on 28 December. Configure Clients now
--  only ADDS the person; Teams and Mapping maps them into a team; and
--  Invites and Access is the one screen where anybody, client user or
--  Dolluz employee, is actually invited.
--
--  THAT SPLIT NEEDS A STATE THE DATABASE DID NOT HAVE. client_user.status
--  knew 'invited', 'active', 'deactivated' and 'blocked'. A person who had
--  been added but not yet invited would have had to be stored as 'invited',
--  which is not only wrong on the screen: the sign-in gate lets 'invited'
--  ask for a code, so somebody nobody had invited could have walked in
--  through the code screen. 'added' is the missing state and it sits below
--  'invited' in every rule that already exists:
--
--     added        the person exists, nobody has told them. No code, no
--                  sign in. mayReceiveCode in ClientLogin_server refuses
--                  them because it names 'invited' and 'active' and this
--                  is neither.
--     invited      an email with a link has gone out
--     active       they have set a password and are in
--     deactivated  turned off
--     blocked      locked out
--
--  WHAT IT CHANGES.
--    1. client_user.status gains 'added' as its first value. Every existing
--       row keeps the value it has: nothing is rewritten.
--    2. a new table, staff_invite, so the same screen can say whether a
--       Dolluz employee has been told about dChat. It is an announcement,
--       not a door: the gate for an employee is still the app_dChat switch
--       in Access Center, and this table never grants anything.
-- ----------------------------------------------------------------------------

USE `dchat`;


-- ── 0. The guard: this file is 037 and it is not first ──────────────────

DROP PROCEDURE IF EXISTS `zz_handover_check_037`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_037`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_user'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '037 is out of order. Run 007 first: there is no `client_user` table to give a new state to.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_invite'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '037 is out of order. Run 007 first: there is no `client_invite` table, so there is nothing for staff_invite to sit beside.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_037`();
DROP PROCEDURE `zz_handover_check_037`;


-- ── 1. Before ───────────────────────────────────────────────────────────

SELECT `status`, COUNT(*) AS people
  FROM `client_user`
 WHERE `deleted_time` IS NULL
 GROUP BY `status`
 ORDER BY `status`;


-- ── 2. The new state ────────────────────────────────────────────────────
--
--  The DEFAULT is deliberately left at 'invited'. Every insert in the code
--  names its state out loud, so the default decides nothing; changing it
--  would only mean that anything written by hand in Workbench landed in a
--  different state from before, which is a surprise nobody asked for.

ALTER TABLE `client_user`
  MODIFY COLUMN `status`
    ENUM('added','invited','active','deactivated','blocked')
    NOT NULL DEFAULT 'invited';


-- ── 3. Telling an employee that dChat is open for them ──────────────────
--
--  ONE ROW PER EMPLOYEE, not one per send. The question the screen asks is
--  "has this person been told", and a second telling replaces the first
--  rather than stacking up beside it. times_sent is there so an admin
--  chasing somebody can see they have already been chased twice.
--
--  NO TOKEN AND NO LINK. There is nothing here to steal. An employee signs
--  in with their own dAdmin password and a code, exactly as they do in
--  every other dApp, and the app_dChat switch in Access Center decides
--  whether that works. This table records a kindness, not an entitlement.

CREATE TABLE IF NOT EXISTS `staff_invite` (
  `emp_id`        VARCHAR(40)  NOT NULL,
  `email`         VARCHAR(180) NOT NULL,
  `invited_by`    VARCHAR(40)  NULL,
  `invited_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `times_sent`    INT UNSIGNED NOT NULL DEFAULT 1,
  `updated_time`  DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`emp_id`),
  KEY `ix_staff_invite_time` (`invited_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ── 4. After ────────────────────────────────────────────────────────────
--
--  The first result must list 'added' among the values. The second must be
--  0 before anybody uses the new screen: nothing here puts a person into
--  the new state, the Add user button does that from now on. The third
--  must be 1: the new table is there.

SELECT COLUMN_TYPE AS client_user_status_values
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'client_user'
   AND COLUMN_NAME = 'status';

SELECT COUNT(*) AS people_added_not_invited
  FROM `client_user`
 WHERE `deleted_time` IS NULL AND `status` = 'added';

SELECT COUNT(*) AS staff_invite_table
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_invite';
