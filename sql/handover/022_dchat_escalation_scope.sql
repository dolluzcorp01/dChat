-- ============================================================================
--  dChat handover 022: an escalation learns who it is for.
--
--  SAFE TO RUN TWICE: yes. The column is added only if it is not already
--  there, the table is CREATE TABLE IF NOT EXISTS, and the one UPDATE
--  matches nothing on a second run because there are no NULL scopes left.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHAT THIS IS FOR.
--  Until now every escalation was about a team, because that was the only
--  thing it could be about: it was raised from a chat, and a chat belongs
--  to a team. From R3 the person raising one says who it is for, and there
--  are three answers:
--
--    general    Everyone mapped to that client's teams, plus admins. The
--               widest of the three.
--    team       One team, chosen by the raiser from the teams they are in.
--               This is what every existing row already is.
--    resource   Named employees, chosen by the raiser. The narrowest.
--
--  WHAT EXISTING ROWS BECOME. team. Not because it is a safe default but
--  because it is what they actually are: every one of them was raised
--  against a team and against nothing else. No row changes meaning.
--
--  team_id STAYS NOT NULL, AND STAYS FILLED, FOR ALL THREE SHAPES. It would
--  be tempting to let it go NULL for a general escalation. It must not.
--  Every index on this table starts with team_id, the command centre groups
--  by it, and the client a row belongs to is reached through it. A general
--  escalation is still raised BY somebody who is in one team and ABOUT one
--  client; the scope widens who it reaches, it does not detach the row from
--  the organisation. A NULL there would turn one simple join into a special
--  case in nine places.
--
--  WHAT THIS FILE DOES NOT DO. It does not change who may SEE or ACT on an
--  escalation. Those are code, they are R4, and they come with their own
--  tests. After this file and R3, a scope is recorded and shown; it does
--  not yet widen or narrow a single permission. That is deliberate: the
--  permission change is the one where a mistake hands a client an admin's
--  button, and it is not riding in on a schema change.
--
--  NO GRANT CHANGE. Handover 007 grants dchat_app on `dchat`.*, which
--  already covers a new table in the same schema.
--
--  SAFE UPDATE MODE. Workbench runs with SQL_SAFE_UPDATES on by default and
--  refuses an UPDATE whose WHERE does not use a key, with error 1175. The
--  UPDATE below matches on `scope`, which is not a key, so it is exactly
--  the shape Workbench refuses. This file turns the guard off around that
--  one statement and puts back WHATEVER IT FOUND, rather than stopping
--  halfway and leaving somebody to finish it by hand. It restores the OLD
--  value, not 1: somebody who had it off on purpose keeps it off.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  0. Run in order.
--
--  This file adds to `escalation` and points a foreign key at it, so 017
--  has to have run. It is checked rather than assumed, because the error
--  MySQL gives for a missing table in an ALTER is not one that tells you
--  which handover you skipped.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_022`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_022`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(160);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'escalation' AS n
            UNION ALL SELECT 'team'
            UNION ALL SELECT 'setting'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('022 is out of order. Run 007 to 021 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_022`();
DROP PROCEDURE `zz_handover_check_022`;


-- ---------------------------------------------------------------------------
--  1. escalation.scope
--
--  Added NULLable first and filled in step 2, then made NOT NULL in step 3.
--  Adding it NOT NULL with a DEFAULT would work on MySQL too, but it would
--  silently stamp 'team' on rows without anybody seeing a row count, and a
--  migration that says how many rows it changed is worth the extra step.
--
--  ENUM rather than a lookup table. Three values, fixed by a decision, read
--  on every list query. A join to fetch one of three words is a join on
--  every page of every escalation list for the rest of the app's life.
--
--  IF NOT EXISTS on ADD COLUMN needs MySQL 8.0.29 or newer, and the suite
--  does not require that, so this does it the portable way: look in
--  information_schema and only ALTER when the column is absent.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_022_add_scope`;
DELIMITER $$
CREATE PROCEDURE `zz_022_add_scope`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'escalation'
           AND COLUMN_NAME  = 'scope'
    ) THEN
        ALTER TABLE `escalation`
            ADD COLUMN `scope` ENUM('general','team','resource') NULL
                AFTER `team_id`;
    END IF;
END$$
DELIMITER ;
CALL `zz_022_add_scope`();
DROP PROCEDURE `zz_022_add_scope`;


-- ---------------------------------------------------------------------------
--  2. Every existing row becomes 'team'.
--
--  See the header: this is what they already are, not a guess.
--
--  The UPDATE is wrapped in the safe-update dance described at the top. On
--  a second run it matches nothing, because no NULL scopes are left, and
--  nothing is written.
-- ---------------------------------------------------------------------------
SET @zz_safe_022 = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

UPDATE `escalation`
   SET `scope` = 'team'
 WHERE `scope` IS NULL;

SET SQL_SAFE_UPDATES = @zz_safe_022;


-- ---------------------------------------------------------------------------
--  3. And now it may never be NULL again.
--
--  Done as a second ALTER rather than in step 1 so that the fill above
--  happens with the column still permissive. A row with no scope is a row
--  no screen knows how to draw, so the database refuses one from here on.
--
--  No DEFAULT. The raise route always says which of the three it is, and a
--  default would quietly accept a request that forgot to.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_022_lock_scope`;
DELIMITER $$
CREATE PROCEDURE `zz_022_lock_scope`()
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'escalation'
           AND COLUMN_NAME  = 'scope'
           AND IS_NULLABLE  = 'YES'
    ) THEN
        ALTER TABLE `escalation`
            MODIFY COLUMN `scope` ENUM('general','team','resource') NOT NULL;
    END IF;
END$$
DELIMITER ;
CALL `zz_022_lock_scope`();
DROP PROCEDURE `zz_022_lock_scope`;


-- ---------------------------------------------------------------------------
--  4. An index for "the open resource escalations on this team".
--
--  The list query already filters by team and status; adding scope to the
--  front of nothing and the back of that pair keeps the existing index
--  useful and lets the page ask for one shape without a scan.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_022_add_index`;
DELIMITER $$
CREATE PROCEDURE `zz_022_add_index`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'escalation'
           AND INDEX_NAME   = 'ix_escalation_scope'
    ) THEN
        ALTER TABLE `escalation`
            ADD KEY `ix_escalation_scope` (`team_id`, `scope`, `status`);
    END IF;
END$$
DELIMITER ;
CALL `zz_022_add_index`();
DROP PROCEDURE `zz_022_add_index`;


-- ---------------------------------------------------------------------------
--  5. escalation_resource: the employees a resource escalation names.
--
--  One row per picked employee. Only ever written for scope = 'resource';
--  the other two shapes have no rows here at all, which is why this is a
--  side table rather than a column of ids on `escalation`. A comma
--  separated list of employee ids in a column is a list nobody can join
--  to, index, or remove one entry from.
--
--  emp_id IS NOT A FOREIGN KEY, and that is on purpose. Employees live in
--  the `dadmin` database, not this one, and dChat reads them read-only
--  through server/auth/dadmin.js. A cross-schema foreign key would couple
--  the two databases together at the storage layer, which is exactly what
--  that file exists to prevent. VARCHAR(20) matches every other emp_id
--  column in this schema.
--
--  WHAT IS NOT STORED HERE. No name and no email. A name is read from
--  dAdmin when a screen needs one, so that somebody who is renamed is
--  renamed everywhere; and an email has no business in this table at all,
--  because the endpoint that feeds the picker is forbidden from sending
--  one to a client.
--
--  ON DELETE CASCADE. If an escalation is ever truly deleted, its picks go
--  with it. Soft deletes set escalation.deleted_time and leave these rows
--  alone, which is what the detail screen needs to draw an old escalation.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_resource` (
  `escalation_id` INT UNSIGNED NOT NULL,
  `emp_id`        VARCHAR(20)  NOT NULL,
  `added_by`      VARCHAR(40)  NOT NULL,
  `added_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  -- The pair is the key: one employee cannot be named twice on the same
  -- escalation, and the database is where that is settled rather than in
  -- whichever route remembers to de-duplicate a list of checkboxes.
  PRIMARY KEY (`escalation_id`, `emp_id`),

  -- "Which escalations name me", for the Escalations page once R4 teaches
  -- it to answer that.
  KEY `ix_escalation_resource_emp` (`emp_id`, `escalation_id`),

  CONSTRAINT `fk_escalation_resource_escalation`
    FOREIGN KEY (`escalation_id`) REFERENCES `escalation` (`escalation_id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  6. What this file did.
--
--  Printed rather than left silent, so whoever runs it can see that the
--  fill in step 2 touched the number of rows they expected and not zero.
-- ---------------------------------------------------------------------------
SELECT 'escalation.scope' AS what,
       COUNT(*) AS rows_total,
       SUM(`scope` = 'general')  AS now_general,
       SUM(`scope` = 'team')     AS now_team,
       SUM(`scope` = 'resource') AS now_resource
  FROM `escalation`;

SELECT 'escalation_resource' AS what, COUNT(*) AS rows_total
  FROM `escalation_resource`;
