-- ============================================================================
--  dChat handover 020: the Apps launcher tiles.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, and the seed rows are
--  INSERT IGNORE, keyed on app_key. A second run adds nothing and changes
--  nothing you edited by hand.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHY THIS EXISTS, AND WHY IT IS A TABLE RATHER THAN A LIST IN CODE.
--  The F1 "Apps" panel draws a tile per app the person has been granted,
--  and each tile opens that app's own address. dAdmin decides the GRANT,
--  in Access Center, and dChat already reads that. What dAdmin does NOT
--  have is a column holding each app's address: it keeps them hard-coded
--  in its own left navbar file, so there is nothing for dChat to read.
--
--  So dChat keeps its own list. The addresses below were copied from
--  dAdmin's navbar on 22 December 2026 and ARE A SECOND COPY: if an app
--  moves, this table and dAdmin's navbar both have to change. That is
--  stated plainly rather than hidden, and it is the reason this is a table
--  and not a constant: an address that moves can be corrected with one
--  UPDATE instead of a deploy.
--
--  THIS TABLE DOES NOT GRANT ANYTHING. A row here means "this app has an
--  address and a badge". Whether a given person may see it is decided
--  every time by dAdmin's Access Center switches, read live. A row added
--  here gives nobody access to anything.
--
--  audience: 'dolluz' for the employee apps, 'client' for the ones a client
--  user may be shown. The two never mix, so no query can hand a client an
--  employee tile by forgetting a clause.
--
--  TWO ROWS ARE SEEDED SWITCHED OFF, ON PURPOSE:
--
--    dEpr    - the only tile a client would ever see. Held off because dEpr
--              has no session a dChat client could carry into it, so the
--              tile would send somebody to a sign-in they do not have. Until
--              that is settled a client gets no tile, and therefore no Apps
--              icon at all. Switching it on later is one UPDATE and needs no
--              code change.
--
--    dSpr    - listed as an employee app in Addendum 03 and named on the F1
--              screen, but dAdmin has no "User Interface" row for it, so
--              there is no address to open. The row is here with an empty
--              address so the gap is visible. Fill in the address and set
--              active = 1 when there is one.
--
--  NOTHING PRIVATE IS IN HERE. App names, public addresses, two letters and
--  a colour. No person, no client, no grant.
--
--  NO NEW GRANT NEEDED. Handover 007 already grants dchat_app
--  SELECT, INSERT, UPDATE, DELETE on `dchat`.*, which covers a new table.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  020 needs the table below to exist already. If it is missing, the CALL
--  fails with a plain message naming it and nothing after this point runs,
--  so a half-built schema is not left behind. Run 007 first, then run this
--  file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_020`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_020`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'setting' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('020 is out of order. Run 007 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_020`();
DROP PROCEDURE `zz_handover_check_020`;

-- ---------------------------------------------------------------------------
--  The tiles.
--
--  app_key matches dadmin.app_visibility.app_name EXACTLY, because that is
--  what the grant is looked up by. A key that does not match an app dAdmin
--  knows about is simply never granted to anybody, so a typo hides a tile
--  rather than exposing one.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `launcher_app` (
  `app_key`      VARCHAR(40)  NOT NULL,
  `label`        VARCHAR(40)  NOT NULL,
  `badge`        VARCHAR(4)   NOT NULL,
  `colour`       CHAR(7)      NOT NULL,
  `url`          VARCHAR(300) NOT NULL DEFAULT '',
  `audience`     ENUM('dolluz','client') NOT NULL DEFAULT 'dolluz',
  `sort_order`   SMALLINT UNSIGNED NOT NULL DEFAULT 100,
  `active`       TINYINT(1)   NOT NULL DEFAULT 1,
  `created_by`   VARCHAR(40)  NOT NULL DEFAULT 'SYSTEM',
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`   VARCHAR(40)  NULL,
  `updated_time` DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`app_key`),
  KEY `ix_launcher_shown` (`audience`, `active`, `sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
--  The seed.
--
--  Order and colours come from the frozen F1 "Apps and Mailbox" screen, read
--  off the drawing itself rather than guessed. dChat is deliberately absent:
--  you are already in it.
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO `launcher_app`
    (`app_key`, `label`, `badge`, `colour`, `url`, `audience`, `sort_order`, `active`)
VALUES
    ('dAttendance', 'dAttendance', 'dA',  '#2F6FD1', 'https://dattendance.dolluzcorp.com/',   'dolluz', 10, 1),
    ('dAssist',     'dAssist',     'dAs', '#1F8A5C', 'https://dassist.dolluzcorp.com/Tickets','dolluz', 20, 1),
    ('dBug',        'dBug',        'dB',  '#B9327F', 'https://dbug.dolluzcorp.com/Tickets',   'dolluz', 30, 1),
    ('dForms',      'dForms',      'dF',  '#6A46C0', 'https://dforms.dolluzcorp.com/',        'dolluz', 40, 1),
    ('dTime',       'dTime',       'dT',  '#2B6CB0', 'https://dtime.dolluzcorp.com/',         'dolluz', 50, 1),
    ('dSlip',       'dSlip',       'dS',  '#C4430A', 'https://dslip.dolluzcorp.com/',         'dolluz', 60, 1),
    -- No address in dAdmin. Off until there is one. See the header.
    ('dSpr',        'dSpr',        'dSp', '#1F8A5C', '',                                      'dolluz', 70, 0),
    -- The only client tile, held off until dEpr can take a dChat client's
    -- sign-in. See the header.
    ('dEpr',        'dEpr',        'dE',  '#0E1B2B', 'https://depr.dolluzcorp.com/',          'client', 10, 0);

-- ---------------------------------------------------------------------------
--  Checks.
-- ---------------------------------------------------------------------------

-- 1. Expect 38 tables in `dchat` after this file: the 37 that were there
--    before, plus launcher_app.
SELECT COUNT(*) AS tables_in_dchat
  FROM information_schema.tables
 WHERE table_schema = 'dchat';

-- 2. Expect 8 rows: 6 employee tiles switched on, dSpr off with no address,
--    and dEpr off for clients.
SELECT `app_key`, `label`, `badge`, `audience`, `active`,
       CASE WHEN `url` = '' THEN 'NO ADDRESS' ELSE `url` END AS `opens`
  FROM `launcher_app`
 ORDER BY `audience`, `sort_order`;

-- 3. Nothing active may have an empty address. Expect an empty result.
SELECT `app_key`, 'active but has no address' AS problem
  FROM `launcher_app`
 WHERE `active` = 1 AND `url` = '';
