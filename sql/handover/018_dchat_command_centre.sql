-- ============================================================================
--  dChat handover 018: the COMMAND CENTRE. The presence rollup, the private
--  chat review flow, and the record of every chat export.
--
--  SAFE TO RUN TWICE: yes. Every table is CREATE TABLE IF NOT EXISTS, every
--  trigger is dropped before it is created, and nothing inserts a row.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE and CREATE TRIGGER in
--  `dchat`. Handover 007 already grants dchat_app SELECT, INSERT, UPDATE and
--  DELETE on `dchat`.*, so these three tables are covered the moment they
--  exist and this file grants nothing further.
--
--  NEEDS 007, 012 AND 017 FIRST.
--
--  ----------------------------------------------------------------------
--  WHY THERE IS NO EVENT LOG OF WHO WAS ONLINE WHEN.
--
--  The obvious design is a row per connect and per disconnect, rolled up
--  nightly into a report. That design also builds, as a side effect, a
--  minute-by-minute record of when every client's staff were at their desk,
--  kept for as long as nobody deletes it. Nobody asked for that, the frozen
--  screen does not draw it, and in a HIPAA-ready app holding data nobody
--  asked for is the thing that goes wrong later.
--
--  So the rollup IS the storage. presence_day holds four numbers per person
--  per day, updated as the day goes along, and the raw comings and goings
--  are never written down at all. The report the F2 screen draws reads this
--  table directly, which is also why it stays fast.
--
--  A DAY IS IST. The whole company's reporting day is Asia/Kolkata, which
--  is what the rest of the suite uses and what config/db.js sets the
--  connection to. The frozen screen offers a time zone CHOICE for display;
--  that converts what is shown and does not re-cut the day.
--
--  AND A CLIENT IS NEVER IN IT. The F2 screen says clients never see hours,
--  and the F1 screen says clients see a dot only. The row that would make a
--  client's hours readable is simply never written: the writer refuses any
--  member key that starts "c:". The CHECK below makes that a rule of the
--  database rather than a habit of the code.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  018 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 012 and 017 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_018`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_018`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'escalation' AS n
      UNION SELECT 'conversation'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('018 is out of order. Run 012 and 017 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_018`();
DROP PROCEDURE `zz_handover_check_018`;

-- ----------------------------------------------------------------------------
-- 1. presence_day
--    Four numbers per employee per day: when they first appeared, when they
--    were last seen, how long they were online and how long they were away.
--
--    Online and away are SECONDS, accumulated as the state changes, so the
--    two added together are the time dChat was open and nothing else is
--    implied. Neither is a measure of work and the screen does not call it
--    one.
--
--    member_key rather than emp_id, so it reads the same as every other key
--    in this database, with a CHECK that refuses a client.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `presence_day` (
  `member_key`      VARCHAR(40) NOT NULL,
  `on_date`         DATE        NOT NULL,
  `first_online`    DATETIME(3) NOT NULL,
  `last_seen`       DATETIME(3) NOT NULL,
  `online_seconds`  INT UNSIGNED NOT NULL DEFAULT 0,
  `away_seconds`    INT UNSIGNED NOT NULL DEFAULT 0,
  `updated_time`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                                ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`member_key`, `on_date`),
  -- The report: a date range, newest first, optionally one person.
  KEY `ix_presence_day_range` (`on_date`, `member_key`),
  -- A CLIENT IS NEVER IN HERE. Enforced by the database, not by the code
  -- remembering.
  CONSTRAINT `ck_presence_day_staff_only` CHECK (`member_key` LIKE 'e:%')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. dm_review_request
--    Reading a one to one chat, for an open escalation, after a reason is
--    given. Addendum 06 item 7 and the frozen F2 page 3.
--
--    THE REASON IS REQUIRED AND IS STORED. It is the only thing that makes
--    this different from an admin reading anybody's private messages
--    whenever they like, and a reason nobody writes down is not a reason.
--
--    status: pending means somebody asked and the two people have not
--    answered; approved and denied are their answer; 'opened_unanswered' is
--    the case the setting private_chat_review_mode governs - an urgent
--    escalation where the admin opened it after the wait expired without an
--    answer. All four are visible in the audit log.
--
--    THE ESCALATION IS REQUIRED. There is no shape of row here that reads a
--    private chat for no stated incident.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `dm_review_request` (
  `request_id`      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id` BIGINT UNSIGNED NOT NULL,
  `escalation_id`   INT UNSIGNED NOT NULL,
  `requested_by`    VARCHAR(20)  NOT NULL,
  `reason`          VARCHAR(500) NOT NULL,
  `status`          ENUM('pending','approved','denied','opened_unanswered') NOT NULL DEFAULT 'pending',
  `answered_by`     VARCHAR(40)  NULL,
  `answered_time`   DATETIME(3)  NULL,
  `created_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`request_id`),
  KEY `ix_dm_review_conv` (`conversation_id`, `status`),
  KEY `ix_dm_review_esc`  (`escalation_id`),
  CONSTRAINT `fk_dm_review_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_dm_review_escalation` FOREIGN KEY (`escalation_id`)
    REFERENCES `escalation` (`escalation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 3. dm_review_session
--    Each actual opening. One row per time the messages were put on a
--    screen, with when it ended.
--
--    APPEND ONLY, by the triggers at the foot of this file, and the audit
--    log gets its own row as well. Two records of the same act, in two
--    tables with different retention, because this is the one thing in
--    dChat that lets a person read messages they are not party to.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `dm_review_session` (
  `session_id`      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `request_id`      INT UNSIGNED NOT NULL,
  `opened_by`       VARCHAR(20)  NOT NULL,
  `opened_time`     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `ended_time`      DATETIME(3)  NULL,
  `messages_shown`  INT UNSIGNED NOT NULL DEFAULT 0,
  `ip`              VARCHAR(45)  NULL,
  PRIMARY KEY (`session_id`),
  KEY `ix_dm_review_session_request` (`request_id`, `session_id`),
  CONSTRAINT `fk_dm_review_session_request` FOREIGN KEY (`request_id`)
    REFERENCES `dm_review_request` (`request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 4. chat_export
--    Every chat export: who, which conversation, which dates, which format
--    and the reason, which the frozen F2 dialog marks required.
--
--    THE EXPORT ITSELF IS NOT STORED. It is built, sent to the browser and
--    forgotten. A copy on this server would be a folder of whole
--    conversations in plain text, sitting outside every other protection in
--    this app, and the audit row says who took one and when, which is what
--    a review needs.
--
--    APPEND ONLY, for the same reason as the audit log.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `chat_export` (
  `export_id`       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id` BIGINT UNSIGNED NOT NULL,
  `taken_by`        VARCHAR(20)  NOT NULL,
  `from_date`       DATE         NULL,
  `to_date`         DATE         NULL,
  `format`          ENUM('html','pdf') NOT NULL DEFAULT 'html',
  `include_threads` TINYINT(1)   NOT NULL DEFAULT 1,
  `message_count`   INT UNSIGNED NOT NULL DEFAULT 0,
  `reason`          VARCHAR(500) NOT NULL,
  `ip`              VARCHAR(45)  NULL,
  `created_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`export_id`),
  KEY `ix_chat_export_conv` (`conversation_id`, `export_id`),
  KEY `ix_chat_export_who`  (`taken_by`, `created_time`),
  CONSTRAINT `fk_chat_export_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
--  Append-only enforcement.
--
--  dm_review_session allows UPDATE of ended_time and messages_shown only,
--  because a session that is still open has to be closed. Everything else
--  about the row is frozen, and there is no DELETE at all.
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_dm_review_session_no_rewrite`;
DROP TRIGGER IF EXISTS `trg_dm_review_session_no_delete`;
DROP TRIGGER IF EXISTS `trg_chat_export_no_update`;
DROP TRIGGER IF EXISTS `trg_chat_export_no_delete`;

DELIMITER $$

CREATE TRIGGER `trg_dm_review_session_no_rewrite`
BEFORE UPDATE ON `dm_review_session`
FOR EACH ROW
BEGIN
    IF  NEW.`request_id`  <> OLD.`request_id`
     OR NEW.`opened_by`   <> OLD.`opened_by`
     OR NEW.`opened_time` <> OLD.`opened_time`
     OR NOT (NEW.`ip` <=> OLD.`ip`)
    THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'dm_review_session records who opened what and when. Only the ending can be written.';
    END IF;
END$$

CREATE TRIGGER `trg_dm_review_session_no_delete`
BEFORE DELETE ON `dm_review_session`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'dm_review_session is append only. Rows cannot be deleted.';
END$$

CREATE TRIGGER `trg_chat_export_no_update`
BEFORE UPDATE ON `chat_export`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'chat_export is append only. Rows cannot be changed.';
END$$

CREATE TRIGGER `trg_chat_export_no_delete`
BEFORE DELETE ON `chat_export`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'chat_export is append only. Rows cannot be deleted.';
END$$

DELIMITER ;


-- ----------------------------------------------------------------------------
--  Checks. Run these after the file and read the answers.
-- ----------------------------------------------------------------------------

SELECT `TABLE_NAME`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat'
  AND `TABLE_NAME` IN ('presence_day', 'dm_review_request', 'dm_review_session', 'chat_export')
ORDER BY `TABLE_NAME`;

-- Four new triggers on top of the six after 017, so ten in all.
SELECT COUNT(*) AS append_only_triggers
FROM `information_schema`.`TRIGGERS`
WHERE `TRIGGER_SCHEMA` = 'dchat';

-- The rollup starts empty and fills as people use the app.
SELECT COUNT(*) AS presence_rows FROM `presence_day`;
