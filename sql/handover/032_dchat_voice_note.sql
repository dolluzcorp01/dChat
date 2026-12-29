-- ============================================================================
--  dChat handover 032: VOICE NOTES. What a recording needs that a file does
--  not, and who has played it.
--
--  SAFE TO RUN TWICE: yes. Every column is added only if it is not already
--  there, the table is CREATE TABLE IF NOT EXISTS, and nothing here writes
--  to a row. A second run adds nothing and destroys nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE and CREATE TABLE in
--  `dchat`. The application account `dchat_app` holds SELECT, INSERT,
--  UPDATE and DELETE on `dchat`.* from 007, so the new table and columns
--  are covered the moment they exist and this file grants nothing further.
--
--  NEEDS 012 AND 015 FIRST: messages and attachments.
--
--  WHAT A VOICE NOTE IS, IN THE DATA.
--
--  An ordinary attachment. The same table, the same private storage, the
--  same signed URL after the same permission check. That is deliberate and
--  it is the whole reason this file is small: a voice note that lived in a
--  table of its own would need its own copy of the permission check, and
--  the second copy is the one that gets it wrong.
--
--  Three things an attachment row does not already carry:
--
--    is_voice    A recording, not a file somebody picked. The screen draws
--                a player instead of a chip, the Files page leaves it out
--                of the file list, and the size and type limits are the
--                voice ones. Drawn from a column rather than guessed from
--                the mime type, because an .m4a somebody attached on
--                purpose is a file and a recording is not.
--
--    waveform    The little bars under the play button. Measured in the
--                browser while recording, from the microphone, and stored
--                as a short string of digits - one 0 to 9 per bar. Reading
--                the audio on the server to draw them would mean ffmpeg
--                and a decode of every note; the picture is decoration and
--                it is honest enough drawn from the recording itself.
--
--    duration_ms Already there, from 015. Nothing to add.
--
--  PLAYED IS ITS OWN TICK, SEPARATE FROM SEEN, which is what sir's screen
--  says: "Played by George, Shoban" under a received note, "Played by 2"
--  under your own. Seen means the message was on the screen; played means
--  somebody listened. A row per person per note, inserted once.
--
--  THE TRANSCRIPT COLUMN IS RESERVED AND UNWRITTEN. The plan has it, the
--  phase does not, and adding it now costs nothing while adding it later
--  costs an ALTER on a big table. Nothing in the code reads or writes it,
--  and until something does, a NULL here means "never transcribed" and not
--  "transcribed to nothing".
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a
--  guard off around statements that do not need it is how a session ends
--  up unguarded.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_032`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_032`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message_attachment'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '032 is out of order. Run 015 first: there is no `message_attachment` table.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '032 is out of order. Run 012 first: there is no `message` table.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_032`();
DROP PROCEDURE `zz_handover_check_032`;


-- ---------------------------------------------------------------------------
--  1. The two columns on the attachment row, and the reserved one on the
--     message row.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_032_add_voice`;
DELIMITER $$
CREATE PROCEDURE `zz_032_add_voice`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message_attachment'
           AND COLUMN_NAME  = 'is_voice'
    ) THEN
        ALTER TABLE `message_attachment`
            ADD COLUMN `is_voice` TINYINT(1) NOT NULL DEFAULT 0
                COMMENT 'A recording made in dChat, not a file somebody picked. Decides the player, the limits, and whether the Files page lists it.'
                AFTER `duration_ms`;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message_attachment'
           AND COLUMN_NAME  = 'waveform'
    ) THEN
        ALTER TABLE `message_attachment`
            ADD COLUMN `waveform` VARCHAR(255) NULL
                COMMENT 'One digit 0-9 per bar, measured in the browser while recording. Decoration: a note with none still plays.'
                AFTER `is_voice`;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'message'
           AND COLUMN_NAME  = 'transcript'
    ) THEN
        ALTER TABLE `message`
            ADD COLUMN `transcript` MEDIUMTEXT NULL
                COMMENT 'RESERVED AND UNWRITTEN. Nothing reads or writes this yet. NULL means never transcribed, not transcribed to nothing.'
                AFTER `body_text`;
    END IF;
END$$
DELIMITER ;
CALL `zz_032_add_voice`();
DROP PROCEDURE `zz_032_add_voice`;


-- ---------------------------------------------------------------------------
--  2. Who has played a note.
--
--  ONE ROW PER PERSON PER NOTE, and the unique key is what makes a second
--  play not a second row: the route inserts and ignores a duplicate rather
--  than reading first and then writing, which two taps a second apart would
--  otherwise both get past.
--
--  THE ROWS GO WITH THE NOTE. ON DELETE CASCADE, because a played tick on a
--  recording that no longer exists is not a record of anything.
--
--  NO FOREIGN KEY ON member_key, the same as every other member key in this
--  database: it names a person in `dadmin` or a client user here, and the
--  generated-column pattern the other tables use is not worth a table whose
--  only job is to say "played".
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `attachment_play` (
  `attachment_play_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `attachment_id`      BIGINT UNSIGNED NOT NULL,
  `member_key`         VARCHAR(40)  NOT NULL
      COMMENT 'e:<emp_id> or c:<client_user_id>, the same shape as every other member key here.',
  `played_time`        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`attachment_play_id`),
  UNIQUE KEY `uq_attachment_play` (`attachment_id`, `member_key`),
  KEY `ix_play_person` (`member_key`, `played_time`),
  CONSTRAINT `fk_play_attachment`
      FOREIGN KEY (`attachment_id`) REFERENCES `message_attachment` (`attachment_id`)
      ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Played ticks for voice notes. Played is not seen: seen means it was on the screen, played means somebody listened.';


-- ---------------------------------------------------------------------------
--  3. Proof.
--
--  The columns must be there, the table must be there with its unique key
--  and its one foreign key, and nothing may have been played: this file
--  only made room.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'message_attachment'
        AND COLUMN_NAME IN ('is_voice', 'waveform', 'duration_ms'))
        AS `voice columns on the attachment, must be 3`,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'message' AND COLUMN_NAME = 'transcript')
        AS `reserved transcript column, must be 1`,
    (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attachment_play')
        AS `played table there, must be 1`,
    (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'attachment_play'
        AND INDEX_NAME = 'uq_attachment_play' AND NON_UNIQUE = 0)
        AS `one row per person per note is enforced, must be 2`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'attachment_play' AND CONSTRAINT_TYPE = 'FOREIGN KEY')
        AS `foreign key to the attachment, must be 1`,
    (SELECT COUNT(*) FROM `attachment_play`)
        AS `notes played so far, must be 0 on a first run`,
    (SELECT COUNT(*) FROM `message_attachment` WHERE `is_voice` = 1)
        AS `voice notes so far, must be 0 on a first run`;
