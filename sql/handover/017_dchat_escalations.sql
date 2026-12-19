-- ============================================================================
--  dChat handover 017: ESCALATIONS. The reason dChat exists.
--
--  SAFE TO RUN TWICE: yes. Every table is CREATE TABLE IF NOT EXISTS, every
--  trigger is dropped before it is created, and the only rows inserted are
--  settings guarded by INSERT IGNORE. A second run adds nothing and destroys
--  nothing. It will NOT upgrade a table you have already created and since
--  changed by hand; that would be a later file.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE and CREATE TRIGGER in
--  `dchat`. The application account `dchat_app` holds SELECT, INSERT, UPDATE
--  and DELETE on `dchat`.* from 007, so these five tables are covered the
--  moment they exist and this file grants nothing further.
--
--  NEEDS 007 AND 012 FIRST. Every table here reaches a team through
--  `conversation`, and three point at `message`.
--
--  A NOTE ON THE PLAN. Section 0.7 of docs/PLAN.md says "the tables exist
--  from 012". They do not: 012 says in its own header that escalations are
--  not in it, and the code wins. This is that file.
--
--  THE SCOPE ANCHOR IS STILL team_id, AND IT IS STILL ON `conversation`.
--  An escalation carries team_id as a real column, which is the one place
--  this schema repeats itself, and it is deliberate: the Escalations page
--  and the command centre both list escalations ACROSS conversations, and
--  the alternative is a join to `conversation` on every row of every list
--  including the ones that have no conversation at all. The foreign key to
--  `conversation` stays, and the application writes team_id from the
--  conversation it read rather than from anything a browser sent.
--
--  WHAT IS NOT HERE. No escalation text of its own beyond a title and a
--  note that an admin typed. The MESSAGE that was escalated is pointed at,
--  never copied: a copy would be a second place message text lives, with a
--  second retention rule and a second thing to delete when somebody deletes
--  a message.
--
--  AND NOTHING IN HERE EVER REACHES AN EMAIL. CLAUDE.md: an escalation mail
--  carries no message text, no file name and no patient detail. The title
--  below is typed by a person and may carry any of the three, so it is
--  treated exactly like message text: it is shown in the app and it is never
--  put in mail_outbox.payload, in audit_log.detail or in a log line.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  017 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 007 and 012 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_017`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_017`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'team' AS n
      UNION SELECT 'conversation'
      UNION SELECT 'message'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('017 is out of order. Run 007 and 012 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_017`();
DROP PROCEDURE `zz_handover_check_017`;

-- ----------------------------------------------------------------------------
-- 1. escalation
--    One row per raised issue. Three states, each with its own timestamp,
--    because the two figures the command centre draws - time to acknowledge
--    and time to resolve - are differences between them and must not be
--    recomputed from an event log that somebody could add a row to.
--
--    reference is the human name, ESC-014 on the frozen screens. It is
--    generated from the id rather than stored as a separate counter: two
--    counters for one thing is one of them being wrong.
--
--    conversation_id and message_id are both NULLABLE. "Raise an escalation"
--    on the Escalations page starts from no message at all, and a message
--    that is later deleted leaves the escalation standing - the issue did
--    not stop existing because somebody removed the message that raised it.
--
--    urgency is the client's own word for how bad it is. It never changes
--    who is notified: Shoban is always notified, which the frozen F1 screen
--    states in its own words.
--
--    owner_* is who is responsible for the fix, set by an admin on the
--    detail screen. Only an employee may own one: an escalation is Dolluz
--    work and assigning it to the client who raised it would be a nonsense.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation` (
  `escalation_id`     INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `team_id`           INT UNSIGNED NOT NULL,
  `conversation_id`   BIGINT UNSIGNED NULL,
  `message_id`        BIGINT UNSIGNED NULL,
  `title`             VARCHAR(200) NOT NULL,
  `urgency`           ENUM('normal','urgent') NOT NULL DEFAULT 'normal',
  `status`            ENUM('open','acknowledged','resolved') NOT NULL DEFAULT 'open',

  -- Who raised it. Same two-column shape as `message`, and the same
  -- generated key, so one helper turns a page of keys into names whatever
  -- the row came from.
  `raised_by_type`    ENUM('employee','client_user') NOT NULL,
  `raised_by_emp_id`  VARCHAR(20)  NULL,
  `raised_by_client_user_id` INT UNSIGNED NULL,

  `owner_emp_id`      VARCHAR(20)  NULL,
  `owner_set_by`      VARCHAR(40)  NULL,
  `owner_set_time`    DATETIME(3)  NULL,

  `raised_time`       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `acknowledged_by`   VARCHAR(40)  NULL,
  `acknowledged_time` DATETIME(3)  NULL,
  `resolved_by`       VARCHAR(40)  NULL,
  `resolved_time`     DATETIME(3)  NULL,
  -- Shared in the chat when the escalation is resolved, per the frozen F2
  -- screen, which labels the field "Resolution note (shared in the chat)".
  -- The client reads this one; the internal notes below they never see.
  `resolution_note`   VARCHAR(2000) NULL,

  `reopened_count`    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  `updated_by`        VARCHAR(40)  NULL,
  `updated_time`      DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_time`      DATETIME(3)  NULL,

  `raised_by_key`     VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `raised_by_type`
                          WHEN 'employee' THEN CONCAT('e:', `raised_by_emp_id`)
                          ELSE CONCAT('c:', `raised_by_client_user_id`)
                        END
                      ) STORED,

  PRIMARY KEY (`escalation_id`),
  -- The Escalations page: this person's team, newest first, filtered by
  -- status. The command centre reads the same index per client.
  KEY `ix_escalation_team`   (`team_id`, `status`, `escalation_id`),
  KEY `ix_escalation_raiser` (`raised_by_key`, `escalation_id`),
  KEY `ix_escalation_owner`  (`owner_emp_id`, `status`),
  KEY `ix_escalation_conv`   (`conversation_id`, `escalation_id`),
  -- The average time to acknowledge, over a date range.
  KEY `ix_escalation_time`   (`raised_time`),

  CONSTRAINT `fk_escalation_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  CONSTRAINT `fk_escalation_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_escalation_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),

  CONSTRAINT `ck_escalation_raiser` CHECK (
    (`raised_by_type` = 'employee'    AND `raised_by_emp_id` IS NOT NULL AND `raised_by_client_user_id` IS NULL) OR
    (`raised_by_type` = 'client_user' AND `raised_by_emp_id` IS NULL     AND `raised_by_client_user_id` IS NOT NULL)
  ),

  -- The states and their stamps cannot disagree. A resolved escalation with
  -- no resolved_time would make every figure on the command centre wrong,
  -- and the place to refuse that is here rather than in whichever route
  -- remembers to.
  CONSTRAINT `ck_escalation_stamps` CHECK (
    (`status` = 'open'         AND `acknowledged_time` IS NULL AND `resolved_time` IS NULL) OR
    (`status` = 'acknowledged' AND `acknowledged_time` IS NOT NULL AND `resolved_time` IS NULL) OR
    (`status` = 'resolved'     AND `resolved_time` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. escalation_event
--    The timeline on the detail screen: raised, notified, acknowledged,
--    owner set, resolved, reopened. APPEND ONLY, by the triggers at the
--    foot of this file.
--
--    It is a record of what happened, not the source of what IS. The status
--    and the five timestamps on `escalation` are the truth; this is what the
--    screen draws underneath them. Reading the state out of an event log is
--    how two screens come to disagree about whether something is resolved.
--
--    detail holds identifiers and counts. NEVER message text, a file name,
--    a note's wording or a patient detail. The same rule as audit_log, and
--    for the same reason: this table is read by people reviewing an incident
--    and it must be safe to read.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_event` (
  `event_id`      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `escalation_id` INT UNSIGNED NOT NULL,
  `kind`          ENUM('raised','notified','acknowledged','owner_set',
                       'note_added','resolved','reopened','message_linked') NOT NULL,
  `actor_type`    ENUM('employee','client_user','system') NOT NULL,
  `actor_id`      VARCHAR(40)  NULL,
  `detail`        JSON         NULL,
  `created_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`event_id`),
  KEY `ix_escalation_event_line` (`escalation_id`, `event_id`),
  CONSTRAINT `fk_escalation_event_escalation` FOREIGN KEY (`escalation_id`)
    REFERENCES `escalation` (`escalation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 3. escalation_note
--    Admin-only internal notes. The frozen F2 screen says it out loud:
--    "Admins only. The client never sees these."
--
--    Not append only, because a note is something a person wrote and
--    CLAUDE.md says anything a user can create they can edit or remove. It
--    soft deletes, so removing one leaves the fact that there was one.
--
--    Only an employee may write one. There is no client column at all, so
--    there is no shape of request that could put a client's words in here
--    and no query that could accidentally show one to a client.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_note` (
  `note_id`       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `escalation_id` INT UNSIGNED NOT NULL,
  `emp_id`        VARCHAR(20)  NOT NULL,
  `body`          VARCHAR(4000) NOT NULL,
  `created_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `edited_time`   DATETIME(3)  NULL,
  `deleted_by`    VARCHAR(40)  NULL,
  `deleted_time`  DATETIME(3)  NULL,
  PRIMARY KEY (`note_id`),
  KEY `ix_escalation_note_line` (`escalation_id`, `note_id`),
  CONSTRAINT `fk_escalation_note_escalation` FOREIGN KEY (`escalation_id`)
    REFERENCES `escalation` (`escalation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 4. escalation_message
--    Messages attached to an escalation. The frozen F2 detail screen draws
--    them as "Linked messages".
--
--    The message is POINTED AT, never copied. A copy would be a second place
--    message text lives, with a second retention rule, and deleting a
--    message would leave its words sitting in here.
--
--    added_by_key is the member key of whoever linked it, employee or
--    client, because a DM participant may share a message to an escalation
--    themselves under "Share to escalation".
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_message` (
  `link_id`       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `escalation_id` INT UNSIGNED NOT NULL,
  `message_id`    BIGINT UNSIGNED NOT NULL,
  `added_by_key`  VARCHAR(40)  NOT NULL,
  `created_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`    VARCHAR(40)  NULL,
  `removed_time`  DATETIME(3)  NULL,
  PRIMARY KEY (`link_id`),
  UNIQUE KEY `uq_escalation_message` (`escalation_id`, `message_id`),
  KEY `ix_escalation_message_msg` (`message_id`),
  CONSTRAINT `fk_escalation_message_escalation` FOREIGN KEY (`escalation_id`)
    REFERENCES `escalation` (`escalation_id`),
  CONSTRAINT `fk_escalation_message_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 5. escalation_seen
--    When each person last looked at an escalation, so the Escalations page
--    can mark what has moved since. One row per person per escalation.
--
--    The same decision as the dAdmin invites badge in 011: the stamp moves
--    when somebody looks, never when a tab opens.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `escalation_seen` (
  `escalation_id` INT UNSIGNED NOT NULL,
  `member_key`    VARCHAR(40)  NOT NULL,
  `seen_time`     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`escalation_id`, `member_key`),
  CONSTRAINT `fk_escalation_seen_escalation` FOREIGN KEY (`escalation_id`)
    REFERENCES `escalation` (`escalation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
--  Append-only enforcement on the timeline.
--
--  DROP then CREATE, because MySQL has no CREATE TRIGGER IF NOT EXISTS. This
--  is what makes the file safe to run twice.
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_escalation_event_no_update`;
DROP TRIGGER IF EXISTS `trg_escalation_event_no_delete`;

DELIMITER $$

CREATE TRIGGER `trg_escalation_event_no_update`
BEFORE UPDATE ON `escalation_event`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'escalation_event is append only. Rows cannot be changed.';
END$$

CREATE TRIGGER `trg_escalation_event_no_delete`
BEFORE DELETE ON `escalation_event`
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'escalation_event is append only. Rows cannot be deleted.';
END$$

DELIMITER ;


-- ----------------------------------------------------------------------------
--  Settings.
--
--  escalation_alerts_to and escalation_email_copy were seeded by 007 and
--  have been marked "Not in force yet" on the Settings screen ever since.
--  They come into force with this file, and the marker comes off in the same
--  change that starts reading them, which is the contract in
--  src/backend_routes/utils/settings.js.
--
--  escalation_always_notify is new. It is the list of employee ids who are
--  told about EVERY escalation whatever else is configured: the frozen F1
--  screen says "Shoban is always notified" and the F2 screen says the same,
--  so it is a list rather than a rule in code, and it defaults to the one
--  person the build is for.
--
--  INSERT IGNORE, so a second run does not overwrite a value an admin has
--  since changed.
-- ----------------------------------------------------------------------------
INSERT IGNORE INTO `setting` (`client_id`, `setting_key`, `setting_value`, `created_by`)
VALUES
  (0, 'escalation_always_notify', 'DZIND002', 'handover-017');


-- ----------------------------------------------------------------------------
--  Checks. Run these after the file and read the answers.
-- ----------------------------------------------------------------------------

-- Five tables, and they should all be here.
SELECT `TABLE_NAME`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat'
  AND `TABLE_NAME` LIKE 'escalation%'
ORDER BY `TABLE_NAME`;

-- Two new triggers on top of the four from 007, so six in all.
SELECT COUNT(*) AS append_only_triggers
FROM `information_schema`.`TRIGGERS`
WHERE `TRIGGER_SCHEMA` = 'dchat';

-- The three escalation settings, two seeded by 007 and one by this file.
SELECT `setting_key`, `setting_value`
FROM `setting`
WHERE `client_id` = 0 AND `setting_key` LIKE 'escalation%'
ORDER BY `setting_key`;
