-- ----------------------------------------------------------------------------
--  HANDOVER 042. `message_attachment`.`waveform` becomes the digit string
--  the voice note handover always meant it to be.
--
--  WHAT IS BROKEN TODAY, IN ONE SENTENCE: nobody can send a voice note.
--
--  The column was created in handover 012 as JSON, back when the plan was an
--  array of amplitudes. Handover 032, which built voice notes, changed its
--  mind and wrote it down: "One digit 0-9 per bar, measured in the browser
--  while recording. Decoration: a note with none still plays." That is a
--  short string, and 032 adds it as VARCHAR(255).
--
--  But 032 only adds the column IF IT IS MISSING, which is the right habit
--  and the reason this slipped. On every database that had run 012 the
--  column was already there, so the ALTER never ran and the column stayed
--  JSON. The server writes a string of digits, MySQL refuses it as invalid
--  JSON text, the upload turns into a 503, and the person recording is told
--  "Could not send that recording. Try again shortly." Every single time.
--
--  A string of digits can look like valid JSON, which is why this was not
--  obvious: "357" is a JSON number and MySQL accepts it. An empty string is
--  not, and neither is "0057", because JSON has no leading zeros. A quiet
--  recording makes bars of zeros, so quiet notes failed first and loudest.
--
--  The smoke run on 29 December 2026 found it. Five checks, one cause.
--
--  WHAT THIS FILE DOES:
--
--    1. Changes the column to VARCHAR(255), exactly as 032 describes it,
--       with 032's own comment on it so the next reader sees one story.
--    2. Keeps whatever is in it. MySQL writes a JSON value out as its own
--       text when the type changes, so nothing is thrown away by the ALTER.
--    3. Then tidies any value that came from the old shape into the new
--       one: digits only, at most sixty of them, and NULL when nothing is
--       left. A waveform is the little bars under the play button and
--       nothing else depends on it, so a note whose bars cannot be read
--       still plays, which is what 032 says should happen.
--
--  NOTHING ELSE CHANGES. No other column, no other table, no row removed.
--
--  SAFE TO RUN TWICE: yes. The second run finds the column is already
--  VARCHAR and says so instead of altering it, and finds no value left to
--  tidy. Both report 0.
--
--  SAFE TO RUN BEFORE THE CODE IS DEPLOYED: yes, and it is the right order.
--  The server already writes a digit string; it is the column that is
--  wrong. The moment this runs, voice notes work.
--
--  SAFE UPDATE MODE. One UPDATE, near the end. The guard comes off on the
--  line before it and goes back on the line after. Never at the top: a
--  check that stops this file must leave your session as it found it.
--
--  COLLATION. Nothing here compares a variable to a column, so there is
--  nothing to pin: the two variables hold a count and a statement to run.
-- ----------------------------------------------------------------------------

USE `dchat`;


-- ----------------------------------------------------------------------------
--  0. ORDER GUARD. 012 built the table and 032 built voice notes. Without
--     both of them there is nothing here to put right.
-- ----------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_042`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_042`()
BEGIN
    IF DATABASE() <> 'dchat' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = '042 must be run inside the dchat database.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message_attachment'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '042 is out of order. Run 012 first: there is no `message_attachment` table.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message_attachment'
           AND COLUMN_NAME  = 'is_voice'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '042 is out of order. Run 032 first: voice notes have not been built yet.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message_attachment'
           AND COLUMN_NAME  = 'waveform'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '042 has nothing to change: `message_attachment` has no `waveform` column. Run 012 and 032 first.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_042`();
DROP PROCEDURE `zz_handover_check_042`;


-- ----------------------------------------------------------------------------
--  1. WHAT IS THERE NOW.
-- ----------------------------------------------------------------------------
SELECT `COLUMN_TYPE`   AS `waveform is`,
       `IS_NULLABLE`   AS `nullable`,
       `COLUMN_COMMENT` AS `comment`
  FROM information_schema.`COLUMNS`
 WHERE `TABLE_SCHEMA` = 'dchat'
   AND `TABLE_NAME`   = 'message_attachment'
   AND `COLUMN_NAME`  = 'waveform';

SELECT COUNT(*)                                          AS `Attachments, all`,
       SUM(`is_voice` = 1)                               AS `Voice notes`,
       SUM(`waveform` IS NOT NULL)                       AS `With a waveform`
  FROM `message_attachment`;


-- ----------------------------------------------------------------------------
--  2. THE COLUMN'S TYPE.
--
--  Only when it is not already text, so a second run changes nothing and
--  says why. MySQL carries a JSON value across as its own text, so the
--  values survive the change and step 3 tidies them.
-- ----------------------------------------------------------------------------
SET @zz_042_is_json = (
    SELECT COUNT(*) FROM information_schema.`COLUMNS`
     WHERE `TABLE_SCHEMA` = 'dchat'
       AND `TABLE_NAME`   = 'message_attachment'
       AND `COLUMN_NAME`  = 'waveform'
       AND `DATA_TYPE`    = 'json');

SET @zz_042_sql = IF(@zz_042_is_json = 1,
    'ALTER TABLE `message_attachment`
       MODIFY COLUMN `waveform` VARCHAR(255) NULL
         COMMENT ''One digit 0-9 per bar, measured in the browser while recording. Decoration: a note with none still plays. Was JSON until handover 042, which is why every voice note failed to send.''',
    'SELECT ''waveform is already text. Nothing to alter.'' AS note');
PREPARE zz_042 FROM @zz_042_sql; EXECUTE zz_042; DEALLOCATE PREPARE zz_042;


-- ----------------------------------------------------------------------------
--  3. ANY VALUE THAT CAME FROM THE OLD SHAPE, IN THE NEW SHAPE.
--
--  An old row reads like "[3, 5, 7]" after the change. The bars are the
--  digits in it, so the brackets, commas and spaces come off. A value that
--  has no digits at all becomes NULL rather than an empty string: "no
--  bars" is a thing the player already knows how to draw, and an empty
--  string is a second way of saying it.
--
--  REGEXP_REPLACE needs MySQL 8, which this is. Sixty bars is the limit the
--  server itself applies, in cleanWave.
-- ----------------------------------------------------------------------------
SELECT COUNT(*) AS `Waveforms to tidy`
  FROM `message_attachment`
 WHERE `waveform` IS NOT NULL
   AND `waveform` <> LEFT(REGEXP_REPLACE(`waveform`, '[^0-9]', ''), 60);


-- ============================================================================
--  THE GUARD COMES OFF HERE. One UPDATE follows, and it goes back on after.
-- ============================================================================
SET @zz_restore_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;

UPDATE `message_attachment`
   SET `waveform` = NULLIF(LEFT(REGEXP_REPLACE(`waveform`, '[^0-9]', ''), 60), '')
 WHERE `waveform` IS NOT NULL
   AND `waveform` <> LEFT(REGEXP_REPLACE(`waveform`, '[^0-9]', ''), 60);

SELECT ROW_COUNT() AS `Waveforms tidied`;

-- ============================================================================
--  AND BACK ON. No write runs below this line.
-- ============================================================================
SET SQL_SAFE_UPDATES = @zz_restore_safe;


-- ----------------------------------------------------------------------------
--  4. PROOF. The first line must read varchar(255).
-- ----------------------------------------------------------------------------
SELECT `COLUMN_TYPE`    AS `waveform is now`,
       `IS_NULLABLE`    AS `nullable`,
       `CHARACTER_MAXIMUM_LENGTH` AS `length`
  FROM information_schema.`COLUMNS`
 WHERE `TABLE_SCHEMA` = 'dchat'
   AND `TABLE_NAME`   = 'message_attachment'
   AND `COLUMN_NAME`  = 'waveform';

SELECT COUNT(*)                     AS `Attachments, all`,
       SUM(`is_voice` = 1)          AS `Voice notes`,
       SUM(`waveform` IS NOT NULL)  AS `With a waveform`,
       SUM(`waveform` REGEXP '[^0-9]') AS `With anything but digits, must be 0`
  FROM `message_attachment`;

SELECT IF(
    EXISTS (SELECT 1 FROM information_schema.`COLUMNS`
             WHERE `TABLE_SCHEMA` = 'dchat'
               AND `TABLE_NAME`   = 'message_attachment'
               AND `COLUMN_NAME`  = 'waveform'
               AND `DATA_TYPE`    = 'varchar'),
    'Done. Voice notes can be sent again.',
    'STOP. waveform is still not text. Nothing above worked; say so rather than retrying.'
) AS `Where this leaves us`;

SELECT @@SQL_SAFE_UPDATES AS `safe updates, back to what it was`;
