-- ============================================================================
--  dChat handover 024: who an escalation is sent TO, and who may act on it.
--
--  SAFE TO RUN TWICE: yes. Every table is CREATE TABLE IF NOT EXISTS, the
--  one column is added only when information_schema says it is absent, the
--  seed row is an INSERT ... ON DUPLICATE KEY UPDATE that changes nothing
--  on a second run, and the one DELETE matches nothing once it has run.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHAT THIS IS FOR. R3 taught an escalation who it is ABOUT: general, one
--  team, or named resources. It did not say who it is FOR. Every employee
--  in the team could see every escalation in it, and only a dChat Admin
--  could acknowledge or resolve one. R3b separates the two questions:
--
--    ABOUT   scope, from handover 022. Unchanged by this file.
--    FOR     a named audience, recorded per escalation, which is what
--            decides who sees it and who may act on it.
--
--  THREE THINGS GO IN.
--
--    escalation_recipient   ONE LIST FOR THE WHOLE COMPANY of the people
--                           who may be chosen as recipients. Managed from
--                           dAdmin, on the dChat Settings page. One of them
--                           is marked "always included".
--
--    escalation_audience    WHO EACH ESCALATION ACTUALLY WENT TO, written
--                           once when it is raised and never recalculated.
--                           A list worked out again later would answer with
--                           today's recipient list and today's managers,
--                           and an escalation would silently change who it
--                           was for months after the fact.
--
--    escalation.audience_set
--                           0 for every row raised before R3b, 1 for every
--                           row raised after it. See step 5: this is the
--                           one thing that lets old escalations keep the
--                           visibility they were raised under.
--
--  WHAT HAPPENS TO ESCALATIONS RAISED BEFORE R3b. Nothing. They keep
--  audience_set = 0 and they stay visible to the team they were raised in,
--  exactly as they are today, and they stay admin-only to act on. They are
--  not backfilled with a guessed audience: inventing a recipient list for a
--  row raised under different rules would put somebody's name on an
--  escalation they were never told about.
--
--  THE "ALWAYS INCLUDED" PERSON IS NOT A SUPER ADMIN. dAdmin has no such
--  tier and this file does not add one. It is a row in a list with a flag
--  on it, seeded to DZIND002 because that is who the build is for, and an
--  admin can move the flag to somebody else without a deploy.
--
--  NO GRANT CHANGE. Handover 007 grants dchat_app on `dchat`.*, which
--  already covers new tables in the same schema.
--
--  SAFE UPDATE MODE. Workbench runs with SQL_SAFE_UPDATES on by default and
--  refuses a DELETE or an UPDATE whose WHERE does not use a key, with error
--  1175. The DELETE in step 6 matches on `setting_key`, which is only half
--  of a unique key, so it is exactly the shape Workbench refuses. The guard
--  is turned off around that one statement and WHATEVER IT FOUND is put
--  back, rather than the file stopping halfway and leaving somebody to
--  finish it by hand. It restores the OLD value, not 1: somebody who had it
--  off on purpose keeps it off.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  0. Run in order.
--
--  This file adds to `escalation` and points foreign keys at it, so 017 and
--  022 both have to have run. Checked rather than assumed, because the
--  error MySQL gives for a missing table in an ALTER does not tell you
--  which handover you skipped.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_024`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_024`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(190);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'escalation' AS n
            UNION ALL SELECT 'escalation_resource'
            UNION ALL SELECT 'setting'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('024 is out of order. Run 007 to 023 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'escalation'
           AND COLUMN_NAME  = 'scope'
    ) THEN
        SIGNAL SQLSTATE '45000'
          SET MESSAGE_TEXT = '024 needs escalation.scope. Run handover 022 first.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_024`();
DROP PROCEDURE `zz_handover_check_024`;


-- ---------------------------------------------------------------------------
--  1. escalation_recipient: the company-wide list.
--
--  ONE LIST, NOT ONE PER CLIENT AND NOT ONE PER TEAM. That is sir's answer
--  4 and it is also the only shape that can be managed: a per-team list
--  would be a list per workspace to keep up to date, and the day one of
--  them is wrong is the day an escalation reaches nobody.
--
--  emp_id IS NOT A FOREIGN KEY, for the reason handover 022 gives at
--  length: employees live in `dadmin` and dChat reads them read-only
--  through server/auth/dadmin.js. A cross-schema foreign key would couple
--  the two databases at the storage layer, which is what that file exists
--  to prevent. The code checks the id against the live directory on every
--  read, so an id for somebody who has left is skipped rather than mailed.
--
--  always_included: the one person who is on every escalation whatever the
--  raiser picked. LOCKED on a general escalation, which has no other
--  recipients at all, and pre-ticked on a team or resource one, where the
--  raiser may add others from this list. More than one row may carry the
--  flag; the code treats it as a set, because "sir and his second" is a
--  thing an admin may reasonably want and a column that holds one id would
--  have to be widened the day they ask.
--
--  removed_time: a soft delete. Taking somebody off the list must not take
--  their name off the escalations they were already on, and those rows
--  point here by employee id.
--
--  WHAT IS NOT STORED HERE. No name and no email. Both are read from
--  dAdmin when a screen or an email needs one, so somebody who is renamed
--  is renamed everywhere.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_recipient` (
  `emp_id`           VARCHAR(20) NOT NULL,
  `always_included`  TINYINT(1)  NOT NULL DEFAULT 0,
  `added_by`         VARCHAR(40) NULL,
  `added_time`       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`       VARCHAR(40) NULL,
  `removed_time`     DATETIME(3) NULL,

  PRIMARY KEY (`emp_id`),

  -- "Who is on the list right now", which is what the picker and the
  -- notifier both ask, and they ask it on every raise.
  KEY `ix_escalation_recipient_live` (`removed_time`, `always_included`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  2. The one seeded row.
--
--  DZIND002, marked always included, because that is who the build is for
--  and because an empty list on the day this ships would mean an
--  escalation that reaches nobody at all.
--
--  ON DUPLICATE KEY UPDATE touching only `added_time` to itself: a second
--  run changes nothing, and in particular it does NOT put the flag back if
--  an admin has deliberately moved it to somebody else, and does not undo a
--  removal.
-- ---------------------------------------------------------------------------
INSERT INTO `escalation_recipient` (`emp_id`, `always_included`, `added_by`)
VALUES ('DZIND002', 1, 'handover_024')
ON DUPLICATE KEY UPDATE `added_time` = `added_time`;


-- ---------------------------------------------------------------------------
--  3. escalation_audience: who each escalation went to.
--
--  WRITTEN ONCE, AT RAISE TIME, AND NEVER RECALCULATED. See the header.
--
--  reason says how they got there, because the four are different facts
--  and a reviewer reading an incident needs to tell them apart:
--
--    always    they carry the always_included flag
--    picked    the raiser chose them from the recipient list
--    manager   they are the current manager, read from dAdmin at raise
--              time, of one of the resources this escalation names
--    raiser    they raised it. Recorded like the rest rather than inferred
--              from escalation.raised_by_*, so one query answers "who may
--              see this" without a special case for the person who started
--              it. A client raiser gets a row here too, which is why the
--              column is a member key and not an employee id.
--
--  member_key, the same `e:DZIND002` / `c:41` shape used by every
--  conversation_member row in this schema. One column that both sides fit
--  in beats two nullable ones and a CHECK nobody reads.
--
--  THE PICKED RESOURCES ARE NOT IN HERE. Sir's answer 2: the people a
--  resource escalation is ABOUT do not see it. They are in
--  escalation_resource and nowhere else, and that table grants nothing.
--
--  ON DELETE CASCADE, like escalation_resource: if a row is ever truly
--  deleted its audience goes with it. A soft delete sets
--  escalation.deleted_time and leaves these rows alone.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_audience` (
  `escalation_id` INT UNSIGNED NOT NULL,
  `member_key`    VARCHAR(40)  NOT NULL,
  `reason`        ENUM('always','picked','manager','raiser') NOT NULL,
  `created_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  -- The pair is the key: one person cannot be on the same escalation
  -- twice, and the database settles that rather than whichever route
  -- remembers to de-duplicate. Somebody who is both the always-included
  -- person and a named manager keeps the first reason that was written.
  PRIMARY KEY (`escalation_id`, `member_key`),

  -- "Which escalations am I on", which is the whole Escalations page for
  -- an employee who is not an admin.
  KEY `ix_escalation_audience_member` (`member_key`, `escalation_id`),

  CONSTRAINT `fk_escalation_audience_escalation`
    FOREIGN KEY (`escalation_id`) REFERENCES `escalation` (`escalation_id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  4. escalation.audience_set
--
--  DEFAULT 0, so every row that exists today is marked "raised before
--  R3b" without a single row being written. The raise route sets 1 from
--  here on.
--
--  WHY A FLAG AND NOT "has no audience rows". Because the two are not the
--  same question. A new escalation whose audience write failed would have
--  no rows either, and treating that as "old" would hand it to the whole
--  team. The flag says what rules the row was raised under; the rows say
--  who it reached.
--
--  IF NOT EXISTS on ADD COLUMN needs MySQL 8.0.29, which the suite does not
--  require, so this looks in information_schema instead.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_024_add_audience_set`;
DELIMITER $$
CREATE PROCEDURE `zz_024_add_audience_set`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'escalation'
           AND COLUMN_NAME  = 'audience_set'
    ) THEN
        ALTER TABLE `escalation`
            ADD COLUMN `audience_set` TINYINT(1) NOT NULL DEFAULT 0
                AFTER `scope`;
    END IF;
END$$
DELIMITER ;
CALL `zz_024_add_audience_set`();
DROP PROCEDURE `zz_024_add_audience_set`;


-- ---------------------------------------------------------------------------
--  5. Nothing is backfilled, and that is the point.
--
--  There is no UPDATE here. Every existing escalation keeps audience_set =
--  0 and keeps the visibility it was raised under: the team can see it, an
--  admin can act on it. See the header.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
--  6. Two settings are retired.
--
--  escalation_alerts_to chose between "all dChat Admins" and "the
--  escalation owner only", and R3b answers that question with the
--  recipient list instead. Two places deciding who is told is one of them
--  being wrong, so the setting goes rather than sitting on the Settings
--  screen doing nothing.
--
--  escalation_always_notify held a comma-separated list of employee ids who
--  were told about every escalation whatever else was set. That is now the
--  "always included" flag on escalation_recipient, which is the same answer
--  in a shape an admin can actually manage: a list of people with names
--  beside them rather than ids typed into a text box, and the same list the
--  raiser picks the rest of the recipients from. Keeping both would be two
--  places deciding the same thing.
--
--  The row is deleted rather than left behind, because a setting that is
--  stored and not read is a setting somebody will change and then wonder
--  why nothing happened. The code stops reading it in the same change that
--  runs this file, which is the contract described in utils/settings.js.
--
--  escalation_email_copy STAYS. Whether an email goes out at all is a
--  separate question from who is on the list, and that one is still live.
--
--  The safe-update dance: see the header.
-- ---------------------------------------------------------------------------
SET @zz_safe_024 = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

DELETE FROM `setting`
 WHERE `setting_key` IN ('escalation_alerts_to', 'escalation_always_notify');

SET SQL_SAFE_UPDATES = @zz_safe_024;


-- ---------------------------------------------------------------------------
--  7. What this file did.
--
--  Printed rather than left silent, so whoever runs it can see the one
--  seeded recipient, an audience table that starts empty, and every
--  existing escalation marked as raised before R3b.
-- ---------------------------------------------------------------------------
SELECT 'escalation_recipient' AS what,
       COUNT(*) AS rows_total,
       SUM(`always_included` = 1 AND `removed_time` IS NULL) AS always_included,
       SUM(`removed_time` IS NULL) AS live
  FROM `escalation_recipient`;

SELECT 'escalation_audience' AS what, COUNT(*) AS rows_total
  FROM `escalation_audience`;

SELECT 'escalation.audience_set' AS what,
       COUNT(*) AS rows_total,
       SUM(`audience_set` = 0) AS raised_before_r3b,
       SUM(`audience_set` = 1) AS raised_after_r3b
  FROM `escalation`;

SELECT 'retired settings' AS what,
       COUNT(*) AS rows_left
  FROM `setting`
 WHERE `setting_key` IN ('escalation_alerts_to', 'escalation_always_notify');
