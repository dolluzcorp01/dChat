-- ============================================================================
--  dChat handover 013: one person's own settings, kept per person.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, nothing else.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHY THIS EXISTS. conversation_member already holds what somebody thinks
--  about ONE conversation: starred, muted, how they want to be told. There
--  was nowhere to put what somebody thinks about dChat itself, and the first
--  thing that needs it is "Hide message previews".
--
--  THAT SETTING IS A PRIVACY SETTING, NOT A DISPLAY ONE. When it is on the
--  server stops sending the preview text at all, rather than the browser
--  hiding text it was given. A preview the browser holds is a preview that
--  is in the page source, in a screenshot and in the back button, which is
--  the whole thing somebody turning it off is trying to avoid.
--
--  ONE ROW PER PERSON PER KEY. member_key is 'e:DZIND002' or 'c:41', the
--  same form the generated columns in handover 012 build, so a client user
--  and an employee cannot collide. pref_key is a short fixed string chosen
--  by the server, never anything a browser sent.
--
--  NOTHING PRIVATE IS IN HERE. A member key, a setting name and a short
--  value. No message text, no addresses, no tokens.
--
--  NO NEW GRANT NEEDED. Handover 007 already grants dchat_app
--  SELECT, INSERT, UPDATE, DELETE on `dchat`.*, which covers a new table.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  013 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 007 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_013`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_013`()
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
        SET msg = CONCAT('013 is out of order. Run 007 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_013`();
DROP PROCEDURE `zz_handover_check_013`;

CREATE TABLE IF NOT EXISTS `person_pref` (
  `member_key`   VARCHAR(40)  NOT NULL,
  `pref_key`     VARCHAR(40)  NOT NULL,
  `pref_value`   VARCHAR(200) NOT NULL,
  `updated_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                              ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`member_key`, `pref_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Expect 26 tables in `dchat` after this file: the 25 handover 012 left,
-- plus person_pref.
SELECT COUNT(*) AS tables_in_dchat
  FROM information_schema.tables
 WHERE table_schema = 'dchat';

-- A quick look at what it holds. Empty on a first run.
SELECT member_key, pref_key, pref_value, updated_time
  FROM `person_pref`
 ORDER BY updated_time DESC;
