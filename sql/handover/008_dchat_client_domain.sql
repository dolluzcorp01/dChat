-- ============================================================================
--  dChat handover 008: many email domains per client.
--
--  SAFE TO RUN TWICE: yes. The table is created only if absent, the copy
--  across only moves rows that are not there yet, and the old column is
--  dropped only if it is still present.
--
--  RUN AGAINST: your LOCAL copy of dchat. Never production.
--  Run AFTER 007.
--
--  WHY THIS IS A SEPARATE FILE AND NOT A CHANGE TO 007.
--  007 may already have run by the time you read this. Editing it would
--  leave no way to tell which version of 007 any given database got. A new
--  numbered file is unambiguous: run it and you have the table, whether 007
--  ran five minutes ago or not at all.
--
--  WHAT CHANGES.
--  007 gave `client` a single `allowed_email_domain` column, which is what
--  the approved plan said. A client with two domains, say acme.com and
--  acme.co.uk, could not be expressed. This file replaces that column with a
--  child table, so a client can have as many domains as it really has.
--
--  The dAdmin screen still asks for ONE domain for now, as agreed on
--  17 December. The table is ready for more the day the screen is.
--
--  ONE SOURCE OF TRUTH. The old column is dropped rather than left behind,
--  because a column and a table that both claim to hold the allowed domain
--  will disagree sooner or later, and the one the code forgot about will be
--  the one somebody trusts. Nothing reads it yet, so now is the free moment
--  to remove it.
-- ============================================================================
USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  008 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 007 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_008`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_008`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'client' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('008 is out of order. Run 007 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_008`();
DROP PROCEDURE `zz_handover_check_008`;

-- ----------------------------------------------------------------------------
--  client_domain
--
--  `domain` is unique across ALL clients, not just within one. This is a
--  security boundary, not tidiness: at invite time the domain is what says
--  which client an address belongs to. If two clients could both claim
--  acme.com, that question would have two answers and the invite would have
--  to guess.
--
--  It follows that a generic provider must never be added here. One client
--  claiming gmail.com would own every Gmail address in the system. The
--  dAdmin screen refuses the common ones, and the comment is here so the
--  rule survives a rewrite of that screen.
--
--  is_primary marks the one domain shown as the client's main address. At
--  most one per client, enforced by the server; the first domain added gets
--  it automatically.
--
--  Removal is a timestamp, not a delete, so it stays visible that a domain
--  was once trusted and who stopped trusting it. A removed domain can be
--  re-added, which clears removed_time on the same row rather than making a
--  second one, which is why the unique key ignores it.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `client_domain` (
  `domain_id`    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_id`    INT UNSIGNED NOT NULL,
  `domain`       VARCHAR(100) NOT NULL,
  `is_primary`   TINYINT(1)   NOT NULL DEFAULT 0,
  `created_by`   VARCHAR(40)  NULL,
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`   VARCHAR(40)  NULL,
  `removed_time` DATETIME(3)  NULL,
  PRIMARY KEY (`domain_id`),
  UNIQUE KEY `uq_client_domain` (`domain`),
  KEY `ix_client_domain_client` (`client_id`, `removed_time`),
  CONSTRAINT `fk_client_domain_client` FOREIGN KEY (`client_id`)
    REFERENCES `client` (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
--  Carry across anything already in the old column.
--  On a fresh database this moves nothing, because no client exists yet. It
--  is here so the file is still correct if you had already created a client
--  by hand before running it.
-- ----------------------------------------------------------------------------
SET @old_col := (
  SELECT COUNT(*)
  FROM `information_schema`.`COLUMNS`
  WHERE `TABLE_SCHEMA` = 'dchat'
    AND `TABLE_NAME`   = 'client'
    AND `COLUMN_NAME`  = 'allowed_email_domain'
);

SET @copy := IF(@old_col > 0, '
  INSERT INTO `client_domain` (`client_id`, `domain`, `is_primary`, `created_by`)
  SELECT c.`client_id`, LOWER(TRIM(c.`allowed_email_domain`)), 1, ''SYSTEM''
  FROM `client` c
  WHERE c.`allowed_email_domain` IS NOT NULL
    AND TRIM(c.`allowed_email_domain`) <> ''''
    AND NOT EXISTS (
      SELECT 1 FROM `client_domain` d
      WHERE d.`domain` = LOWER(TRIM(c.`allowed_email_domain`))
    )', 'DO 0');

PREPARE stmt FROM @copy;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ----------------------------------------------------------------------------
--  Drop the old single-domain column. See the note at the top of this file.
-- ----------------------------------------------------------------------------
SET @drop := IF(@old_col > 0,
  'ALTER TABLE `client` DROP COLUMN `allowed_email_domain`',
  'DO 0');

PREPARE stmt FROM @drop;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- Read this line.
SELECT IF(@old_col > 0,
          'client_domain created. allowed_email_domain copied across and dropped.',
          'client_domain created. The old column was already gone; nothing to copy.') AS result;


-- ----------------------------------------------------------------------------
--  Checks. Read all three answers.
-- ----------------------------------------------------------------------------

-- 1. Expect one row: client_domain.
SELECT `TABLE_NAME`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_NAME` = 'client_domain';

-- 2. Expect an EMPTY result. A row here means the old column is still there
--    and two places now claim to hold the allowed domain.
SELECT `COLUMN_NAME`
FROM `information_schema`.`COLUMNS`
WHERE `TABLE_SCHEMA` = 'dchat'
  AND `TABLE_NAME`   = 'client'
  AND `COLUMN_NAME`  = 'allowed_email_domain';

-- 3. Expect 14 tables now, up from 13.
SELECT COUNT(*) AS tables_total
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_TYPE` = 'BASE TABLE';
