-- ============================================================================
--  dChat handover 023: a workspace says whether leadership is in it.
--
--  SAFE TO RUN TWICE: yes. The column is added only when it is not already
--  there, and there is no UPDATE and no DELETE in this file at all.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHAT THIS IS FOR.
--  The people named in the `escalation_always_notify` setting are put into
--  every workspace automatically. That is right for most workspaces and
--  wrong for some, and until now there was no way to say which: removing
--  one of them worked until somebody opened the member list, and then they
--  were back, because the top-up ran again and cleared the removal.
--
--  R5 fixes the top-up so a removal stands, and this column is the other
--  half: a switch in dAdmin, per workspace, saying whether those people are
--  put in at all.
--
--  DEFAULT 1, WHICH IS WHAT HAPPENS TODAY. Every existing workspace keeps
--  the behaviour it has. Nobody is added to a workspace by this file and
--  nobody is removed from one. It adds a column and nothing else.
--
--  WHY NOT A SETTING. A setting is one answer for the whole company, and
--  the answer is per workspace: leadership belongs in the escalation-heavy
--  ones and not in every internal room. One column on the row it describes.
--
--  WHY IT IS NOT NAMED include_admins. It is read as "include me" by the
--  person setting it up in dAdmin, and the list it governs is a named list
--  in a setting rather than the Admin tier. `include_always_in` says what
--  it actually gates: the always-in list.
--
--  ALERTS DO NOT GO THROUGH THIS. Who is told about an escalation is read
--  from `escalation_always_notify` and never from team membership, so
--  switching this off for a workspace does not stop leadership hearing
--  about escalations in it. That is deliberate, it is already how the code
--  works, and R5 adds a test that proves it stays that way.
--
--  NO GRANT CHANGE. Handover 007 grants dchat_app on `dchat`.*, which
--  already covers a new column on an existing table.
--
--  NO SAFE UPDATE DANCE IS NEEDED HERE, and that is worth saying rather
--  than leaving somebody to wonder: the rule applies to every DELETE and
--  every UPDATE, and this file has neither. It adds a column with a
--  default, which MySQL fills itself.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  0. Run in order.
--
--  This file alters `team`, so 007 has to have run. It is checked rather
--  than assumed, because the error MySQL gives for a missing table in an
--  ALTER does not tell you which handover you skipped.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_023`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_023`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(160);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'team' AS n
            UNION ALL SELECT 'team_member'
            UNION ALL SELECT 'setting'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('023 is out of order. Run 007 to 022 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_023`();
DROP PROCEDURE `zz_handover_check_023`;


-- ---------------------------------------------------------------------------
--  1. team.include_always_in
--
--  IF NOT EXISTS on ADD COLUMN needs MySQL 8.0.29 or newer, and this suite
--  does not require that, so it is done the portable way: look in
--  information_schema and only ALTER when the column is absent.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_023_add_include`;
DELIMITER $$
CREATE PROCEDURE `zz_023_add_include`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'team'
           AND COLUMN_NAME  = 'include_always_in'
    ) THEN
        ALTER TABLE `team`
            ADD COLUMN `include_always_in` TINYINT(1) NOT NULL DEFAULT 1
                COMMENT 'Put the escalation_always_notify people in this workspace. Default on.'
                AFTER `lead_emp_id`;
    END IF;
END$$
DELIMITER ;
CALL `zz_023_add_include`();
DROP PROCEDURE `zz_023_add_include`;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The column must be there, NOT NULL, and defaulted to 1, and every
--  existing workspace must read 1, because nothing in this file turned
--  anything off.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'team'
        AND COLUMN_NAME  = 'include_always_in'
        AND IS_NULLABLE  = 'NO'
        AND COLUMN_DEFAULT = '1')
        AS `column there and defaulted on, must be 1`,
    (SELECT COUNT(*) FROM `team` WHERE `include_always_in` = 1)
        AS `workspaces with it on`,
    (SELECT COUNT(*) FROM `team` WHERE `include_always_in` = 0)
        AS `workspaces with it off, must be 0 on a first run`;
