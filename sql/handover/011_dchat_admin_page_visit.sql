-- ============================================================================
--  dChat handover 011: when each admin last opened a dChat setup page.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, nothing else.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHY THIS EXISTS. The frozen dAdmin screens show "Invites and Access
--  (3 new)" in the menu and a "NEW SINCE YOUR LAST VISIT" tile on the page.
--  Both need one fact nothing else in the schema holds: when THIS admin last
--  looked. It cannot be derived from the invites themselves, and it cannot
--  live in dadmin, because dChat must never write to dadmin.
--
--  ONE ROW PER ADMIN PER PAGE. page_key is a short fixed string chosen by
--  the server, never anything a browser sent. Today there is one key,
--  'invites'; the table is shaped for more because the next page that wants
--  a badge should not need another migration.
--
--  NOTHING PRIVATE IS IN HERE. An employee id, a page name and a timestamp.
--  No addresses, no message text, no tokens.
--
--  NO NEW GRANT NEEDED. Handover 007 already grants dchat_app
--  SELECT, INSERT, UPDATE, DELETE on `dchat`.*, which covers a new table.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  011 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 007 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_011`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_011`()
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
        SET msg = CONCAT('011 is out of order. Run 007 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_011`();
DROP PROCEDURE `zz_handover_check_011`;

CREATE TABLE IF NOT EXISTS `admin_page_visit` (
  `visit_id`    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `emp_id`      VARCHAR(20)  NOT NULL,
  `page_key`    VARCHAR(40)  NOT NULL,
  `seen_time`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`visit_id`),
  UNIQUE KEY `uq_admin_page_visit` (`emp_id`, `page_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A quick look at what it holds.
SELECT emp_id, page_key, seen_time FROM `admin_page_visit` ORDER BY seen_time DESC;
