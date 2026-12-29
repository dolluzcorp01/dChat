-- ============================================================================
--  dChat handover 035: ONE FLAG that says which client row is Dolluz itself.
--
--  SAFE TO RUN TWICE: yes. The column is added only if it is missing, and
--  the one UPDATE only sets rows that are not already set. A second run
--  changes nothing.
--
--  RUN AGAINST: your LOCAL MySQL, the `dchat` database. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  from 007, so the new column is covered the moment it exists and this
--  file grants nothing further.
--
--  NEEDS 007 FIRST. It is a column on `client`.
--
--  WHY IT EXISTS, AND WHY THE LAST ATTEMPT WAS WRONG.
--
--  One client row is Dolluz Corp itself, not a customer. Its people are
--  employees: they already have accounts, and the way they join a workspace
--  is "Map employee" on Teams and Mapping. Inviting one of them as a client
--  user would build a second identity for a real person, on the customer
--  side of the wall.
--
--  So dChat has to know which row that is. Handover 034's round worked it
--  out from the directory: a client whose allowed domain is one Dolluz
--  employees use. That was wrong, and Pavithran found it on the first try.
--  A test employee on gmail.com makes gmail.com "a domain employees use",
--  and Al-Futtaim, whose allowed domain is gmail.com, was told it was the
--  Dolluz Corp row. Public mailbox domains are allowed on purpose - the
--  warning about them says "warn, do not block" - so this was never a rare
--  edge: any client using one would have been mistaken for us.
--
--  A DOMAIN IS NOT AN IDENTITY. Who a client row IS cannot be worked out
--  from an address, because addresses are shared, reused and public. It is
--  a fact about the row, so it is stored on the row, set once, by hand,
--  here. Nothing in the application ever writes it.
--
--  WHICH ROW. Matched on `short_code` first, because that is unique and is
--  what an admin typed deliberately; on the exact name second. If neither
--  matches, the file says so and sets nothing rather than guessing - a
--  wrong row flagged here is a client who can never be given users.
--
--  IF YOUR DOLLUZ ROW IS NAMED DIFFERENTLY, edit the two values in step 2
--  before running this. They are on their own lines and marked.
--
--  THE UPDATE AND THE GUARD. There is exactly one UPDATE, in step 2.
--  SQL_SAFE_UPDATES is saved on the line before it and put back on the line
--  after, and nowhere else: the check and the ALTER above run with the
--  guard exactly as the person running this had it.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind,
--  and it runs before anything touches SQL_SAFE_UPDATES: a file that turned
--  the guard off and then failed a check would leave the session unguarded
--  without saying so.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_035`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_035`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '035 is out of order. Run 007 first: there is no `client` table to add a column to.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_035`();
DROP PROCEDURE `zz_handover_check_035`;


-- ---------------------------------------------------------------------------
--  1. The column.
--
--  Nobody is internal until step 2 says so, which is the right starting
--  point: a flag that defaulted to anything else would mark every customer.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_035_add_flag`;
DELIMITER $$
CREATE PROCEDURE `zz_035_add_flag`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'client'
           AND COLUMN_NAME  = 'is_internal'
    ) THEN
        ALTER TABLE `client`
            ADD COLUMN `is_internal` TINYINT(1) NOT NULL DEFAULT 0
                COMMENT 'This row is Dolluz Corp itself, not a customer. Set by hand in handover 035 and never written by the application. Its people are employees and join a workspace with Map employee, so it has no client users.'
                AFTER `short_code`;
    END IF;

    -- NO INDEX. There is one internal row out of a handful of clients, and
    -- every read of this column is on a row already being read by its key.
END$$
DELIMITER ;
CALL `zz_035_add_flag`();
DROP PROCEDURE `zz_035_add_flag`;


-- ---------------------------------------------------------------------------
--  Before. Which rows are marked now. On a first run this is empty.
-- ---------------------------------------------------------------------------
SELECT `client_id`, `name`, `short_code`, `is_internal`
  FROM `client`
 WHERE `deleted_time` IS NULL
 ORDER BY `name`;


-- ---------------------------------------------------------------------------
--  2. Mark the Dolluz row.
--
--  EDIT THESE TWO LINES if your Dolluz client row is named or coded
--  differently. The short code wins; the name is the fallback.
-- ---------------------------------------------------------------------------
SET @zz_035_code = 'DZ'           COLLATE utf8mb4_unicode_ci;
SET @zz_035_name = 'Dolluz Corp'  COLLATE utf8mb4_unicode_ci;

-- Checks first, while the guard is still as the person running this had it.
SELECT COUNT(*) AS `rows matching the short code, 0 or 1`
  FROM `client`
 WHERE `deleted_time` IS NULL
   AND `short_code` = @zz_035_code;

SELECT COUNT(*) AS `rows matching the name, 0 or 1`
  FROM `client`
 WHERE `deleted_time` IS NULL
   AND `name` = @zz_035_name;

-- The one write. Only rows not already marked, so a second run is a no-op.
SET @zz_035_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;
UPDATE `client`
   SET `is_internal` = 1,
       `updated_by`  = 'SYSTEM'
 WHERE `deleted_time` IS NULL
   AND `is_internal` = 0
   AND (`short_code` = @zz_035_code OR `name` = @zz_035_name);
SET SQL_SAFE_UPDATES = @zz_035_safe;

SELECT ROW_COUNT() AS `rows marked`,
       'Expect 1 on a first run and 0 on a second. 0 on a FIRST run means neither the short code nor the name above matched: edit them and run step 2 again.' AS `note`;


-- ---------------------------------------------------------------------------
--  3. Proof.
--
--  The column exists and is required, exactly one row is marked, and that
--  row is the one you meant.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'client'
        AND COLUMN_NAME  = 'is_internal'
        AND IS_NULLABLE  = 'NO')
        AS `column there and required, must be 1`,
    (SELECT COUNT(*) FROM `client`
      WHERE `deleted_time` IS NULL AND `is_internal` = 1)
        AS `internal rows, must be 1`;

-- Read it and check the name with your own eyes. A wrong row here is a
-- client who can never be given users.
SELECT `client_id`, `name`, `short_code`, `status`
  FROM `client`
 WHERE `deleted_time` IS NULL AND `is_internal` = 1;

-- Check. Every other client is still a customer. Expect every row to read
-- 0, and expect your real clients to be in this list.
SELECT `client_id`, `name`, `short_code`, `is_internal`
  FROM `client`
 WHERE `deleted_time` IS NULL AND `is_internal` = 0
 ORDER BY `name`;
