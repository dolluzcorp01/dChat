-- ============================================================================
--  dChat handover 026: tell a switch removal from a removal somebody meant.
--
--  SAFE TO RUN TWICE: yes. The column is added only when it is not already
--  there, and there is no UPDATE and no DELETE in this file at all.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHAT WENT WRONG, AND WHY A COLUMN FIXES IT.
--
--  R5 did two right things that fight each other, and the fight is a bug
--  that cost sir every chat he had.
--
--    1. "A removal now sticks." The top-up that puts the always-in people
--       into every workspace used to clear removed_time, so taking one of
--       them out lasted until the next page load. R5 made the insert a
--       no-op on a row that already exists, so an explicit removal stands.
--
--    2. "Include Dolluz leadership", handover 023. Switching it off sets
--       removed_time on the rows the top-up put there. Switching it back
--       on calls the top-up again.
--
--  Put together: switching OFF removes the row, and switching ON runs an
--  insert that collides with that row and does nothing, because of fix 1.
--  removed_time is never cleared. The switch works one way only. On 24
--  December that took sir out of his workspaces, and because a DM is filed
--  under a team, it took his one to one chats with it.
--
--  The two removals cannot be told apart today: both set removed_time, both
--  sit on a row with auto_added = 1. This column is the difference. The
--  switch marks what IT removed; switching back on restores only those.
--  A removal somebody made by hand has auto_removed = 0 and stays removed,
--  which is the whole of fix 1 and it keeps working.
--
--  DEFAULT 0, WHICH IS WHAT EVERY EXISTING ROW MEANS. A row removed before
--  this column existed reads as "a person did this", so nothing already in
--  the table is restored by surprise. Sir's own rows are put back by a
--  local script, by hand, with counts either side: see
--  sql/local/restore_include_switch_removals.sql.
--
--  NO GRANT CHANGE. Handover 007 grants dchat_app on `dchat`.*, which
--  already covers a new column on an existing table.
--
--  NO SAFE UPDATE DANCE IS NEEDED HERE, and it is worth saying rather than
--  leaving somebody to wonder: the rule covers every DELETE and every
--  UPDATE, and this file has neither. It adds a column with a default,
--  which MySQL fills itself.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  0. Run in order.
--
--  This file alters `team_member`, so 007 has to have run, and it only
--  makes sense once 023 has added the switch it describes.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_026`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_026`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(200);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'team' AS n
            UNION ALL SELECT 'team_member'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('026 is out of order. Run 007 to 025 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'team'
           AND COLUMN_NAME  = 'include_always_in'
    ) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = '026 needs handover 023 first: team.include_always_in is missing.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_026`();
DROP PROCEDURE `zz_handover_check_026`;


-- ---------------------------------------------------------------------------
--  1. team_member.auto_removed
--
--  IF NOT EXISTS on ADD COLUMN needs MySQL 8.0.29 or newer, and this suite
--  does not require that, so it is done the portable way: look in
--  information_schema and only ALTER when the column is absent.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_026_add_auto_removed`;
DELIMITER $$
CREATE PROCEDURE `zz_026_add_auto_removed`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'team_member'
           AND COLUMN_NAME  = 'auto_removed'
    ) THEN
        ALTER TABLE `team_member`
            ADD COLUMN `auto_removed` TINYINT(1) NOT NULL DEFAULT 0
                COMMENT 'This row was removed by the Include leadership switch, not by a person. Switching it back on restores only these.'
                AFTER `auto_added`;
    END IF;
END$$
DELIMITER ;
CALL `zz_026_add_auto_removed`();
DROP PROCEDURE `zz_026_add_auto_removed`;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The column must be there, NOT NULL, defaulted to 0, and no existing row
--  may carry a 1: nothing in this file marked anything.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'team_member'
        AND COLUMN_NAME  = 'auto_removed'
        AND IS_NULLABLE  = 'NO'
        AND COLUMN_DEFAULT = '0')
        AS `column there and defaulted off, must be 1`,
    (SELECT COUNT(*) FROM `team_member` WHERE `auto_removed` = 1)
        AS `rows marked as switch removals, must be 0 on a first run`,
    (SELECT COUNT(*) FROM `team_member`
      WHERE `removed_time` IS NOT NULL AND `auto_added` = 1)
        AS `removed auto-added rows, the ones the local script looks at`;
