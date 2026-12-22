-- ============================================================================
--  dChat handover 021: the private chat review is removed.
--
--  SAFE TO RUN TWICE: yes. Every DROP is IF EXISTS and the DELETE matches
--  rows that are already gone on a second run. A second run changes nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHAT THIS FILE UNDOES, AND WHY.
--  Handovers 018 and 019 built a way for a super admin to read a one to one
--  chat they were not in: ask, with a reason, against an open escalation;
--  both people answer; an urgent request may go ahead on silence. It was
--  built carefully and it worked. Shoban decided on 22 December 2026 that
--  it should not exist at all, and that nothing in dChat may let anybody
--  read another person's chat. So it goes, whole.
--
--  The code went in the same change. This file takes away the three tables
--  behind it and the five settings that tuned it.
--
--  WHAT IS KEPT, DELIBERATELY:
--
--    audit_log      Every row the review flow ever wrote STAYS. A request,
--                   an override, an opening and a closing are a record of
--                   somebody reading somebody else's messages, and that is
--                   exactly the kind of record you do not delete because
--                   the feature was retired. utils/audit.js keeps the
--                   English words for those actions so an old row still
--                   reads as a sentence. NOT ONE ROW IS TOUCHED HERE.
--
--    chat_export    Stays, with its two triggers. It is not the same thing:
--                   an export only ever copies a conversation the person
--                   asking is already a member of, so it was never a way
--                   past anybody's privacy.
--
--    private_chat_urgent_hours
--                   NO. This one goes too. It was already dead before
--                   today, replaced by the minutes key in 019, and leaving
--                   a setting behind that nothing reads is how a screen
--                   comes to offer a choice that does nothing.
--
--  ORDER OF THE DROPS. dm_review_answer and dm_review_session both point at
--  dm_review_request with a foreign key, so the children go first or MySQL
--  refuses. Triggers are dropped with their tables anyway; they are named
--  here as well so a half-removed database from an interrupted run comes
--  out clean.
--
--  NO GRANT CHANGE. Handover 007 grants dchat_app on `dchat`.*, which does
--  not need narrowing because a table that is gone cannot be selected from.
--
--  SAFE UPDATE MODE. Workbench runs with SQL_SAFE_UPDATES on by default and
--  refuses a DELETE whose WHERE does not use a key, with error 1175. The
--  DELETE below matches on setting_key, which is not the primary key, so it
--  is exactly the shape Workbench refuses. This file turns the guard off
--  around that one statement and puts back whatever it found, rather than
--  stopping halfway and leaving somebody to finish it by hand. It restores
--  the OLD value, not 1: somebody who had it off on purpose keeps it off.
-- ============================================================================

USE `dchat`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  021 needs `setting` to exist, because it deletes rows from it, and it
--  expects 020 to have run, because the files are a chain and running them
--  out of order is how a database ends up in a state nobody can describe.
--  If either is missing the CALL fails with a plain message naming it and
--  nothing after this point runs.
--
--  The review tables themselves are NOT required. A database where they
--  were never built is already in the state this file is trying to reach,
--  and it should finish quietly rather than refuse.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_021`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_021`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'setting' AS n
            UNION ALL SELECT 'launcher_app'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('021 is out of order. Run 007 to 020 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_021`();
DROP PROCEDURE `zz_handover_check_021`;

-- ---------------------------------------------------------------------------
--  1. The triggers that made the review tables append-only.
--
--  They exist to stop somebody quietly rewriting the record of a reading.
--  With the tables going, they have nothing to protect. The two chat_export
--  triggers are NOT in this list and are left exactly as they are.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_dm_review_answer_no_delete`;
DROP TRIGGER IF EXISTS `trg_dm_review_answer_no_rewrite`;
DROP TRIGGER IF EXISTS `trg_dm_review_session_no_rewrite`;
DROP TRIGGER IF EXISTS `trg_dm_review_session_no_delete`;
DROP TRIGGER IF EXISTS `trg_dm_review_request_no_delete`;

-- ---------------------------------------------------------------------------
--  2. The tables, children first.
--
--  dm_review_answer   one row per person asked, and what they said.
--  dm_review_session  one row per actual opening, with what was shown.
--  dm_review_request  the ask itself, with its reason.
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS `dm_review_answer`;
DROP TABLE IF EXISTS `dm_review_session`;
DROP TABLE IF EXISTS `dm_review_request`;

-- ---------------------------------------------------------------------------
--  3. The five settings.
--
--  Named one by one rather than matched with LIKE 'private_chat%'. A LIKE
--  in a DELETE is a pattern somebody else's key can wander into later, and
--  this file runs by hand on a real database.
--
--  client_id is not named either, so a per-client override of one of these
--  goes with the global row. There are none today; there must be none
--  tomorrow.
-- ---------------------------------------------------------------------------
SET @zz_021_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

DELETE FROM `setting`
 WHERE `setting_key` IN (
     'private_chat_review_mode',
     'private_chat_review_wait_minutes',
     'private_chat_review_open_minutes',
     'private_chat_review_days_before',
     'private_chat_urgent_hours'
 );

SET SQL_SAFE_UPDATES = @zz_021_safe;

-- ---------------------------------------------------------------------------
--  4. Say what is left, so the person running this can see it worked.
--
--  Three zeroes and an untouched audit log is a clean run.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME LIKE 'dm\_review\_%')                   AS review_tables_left,
    (SELECT COUNT(*) FROM `setting`
      WHERE `setting_key` LIKE 'private\_chat\_%')             AS review_settings_left,
    (SELECT COUNT(*) FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = DATABASE()
        AND TRIGGER_NAME LIKE 'trg\_dm\_review\_%')            AS review_triggers_left,
    (SELECT COUNT(*) FROM `audit_log`
      WHERE `action` LIKE 'dm\_review\_%')                     AS old_audit_rows_kept;

-- ============================================================================
--  Done. Nothing in this file touches dadmin or depr, and nothing in it
--  deletes an audit row.
-- ============================================================================
