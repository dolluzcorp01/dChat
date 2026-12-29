-- ============================================================================
--  dChat handover 027: TICKETS. Tasks between two people.
--
--  SAFE TO RUN TWICE: yes. Every table is CREATE TABLE IF NOT EXISTS, every
--  trigger is dropped before it is created, and nothing here deletes or
--  rewrites a row. A second run adds nothing and destroys nothing. It will
--  NOT upgrade a table you have already created and since changed by hand;
--  that would be a later file.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE and CREATE TRIGGER in
--  `dchat`. The application account `dchat_app` holds SELECT, INSERT, UPDATE
--  and DELETE on `dchat`.* from 007, so these three tables are covered the
--  moment they exist and this file grants nothing further.
--
--  NEEDS 007 AND 012 FIRST. The ticket reaches a team directly and reaches a
--  conversation for its DM card; the comment reactions are shaped on the
--  message ones.
--
--  THE TYPES EVERY FOREIGN KEY HERE HAD TO MATCH, read out of those two
--  files rather than guessed. MySQL refuses a foreign key whose column
--  differs from the one it points at in type, width or signedness, with
--  error 3780, and it refuses the whole CREATE TABLE, so a single wrong
--  word leaves nothing behind:
--
--    team.team_id                      INT UNSIGNED     (007)
--    conversation.conversation_id      BIGINT UNSIGNED  (012)
--
--  Two more are matched although nothing here points at them with a key,
--  because a column that holds the same thing should look the same:
--
--    client_user.client_user_id        INT UNSIGNED     (007)
--    dadmin employee ids               VARCHAR(20)      (007, 012, 017)
--
--  The three tables below also point at each other, and those columns are
--  declared from the same line as the key they follow: ticket.ticket_id and
--  ticket_comment.ticket_comment_id are both INT UNSIGNED, so the columns
--  that reference them are too. Tasks and their comments are counted in
--  millions at the outside, not in billions like messages.
--
--  WHAT A TICKET IS, in sir's words of 22 December 2026:
--
--    THREE ROLES, AND TWO OF THEM NEVER CHANGE. The ASSIGNER raised it. The
--    OWNER is the person it was assigned to, full stop, even after they hand
--    the work to somebody else. The WORKER is whoever is doing it, which
--    starts as the owner and only the owner may change. Handing the work
--    over is not handing the task over. Two triggers below refuse an UPDATE
--    that touches the assigner or the owner, because a rule stated in a
--    route is a rule one forgotten route breaks.
--
--    STATUS IS in_progress, done OR cancelled. There is no 'open': a task is
--    In progress from the second it is assigned. Overdue is not a status, it
--    is in_progress with an ETA in the past, worked out when the row is
--    drawn. Storing it would mean a sweeper that writes to every row in the
--    table every minute and a status that is wrong between the sweeps.
--
--    THE ASSIGNER CANNOT CANCEL. They ask; the owner accepts or declines.
--    Accepted is cancelled and cancelled is final. The request lives on the
--    row: who asked, when, what the owner answered and when.
--
--  THE ETA IS EPOCH MILLISECONDS IN A BIGINT, NOT A DATETIME. The pool in
--  config/db.js runs on "+05:30". A DATETIME holding UTC would be read back
--  through that and come out five and a half hours wrong, and
--  CURRENT_TIMESTAMP on such a column would write IST into a UTC field.
--  Changing the pool would move every date on every screen in the app. A
--  BIGINT of milliseconds is a moment no connector setting can misread.
--  Beside it, eta_zone keeps the IANA zone the assigner typed in, as a
--  label, so their own screen can read the ETA back the way they wrote it
--  while everybody else reads it in theirs.
--
--  AND NOTHING IN HERE EVER REACHES AN EMAIL. CLAUDE.md, no exceptions. The
--  title and the description below are typed by a person and may carry
--  message text, a file name or a patient detail, so they are treated
--  exactly like message text: shown in the app, and never put in
--  mail_outbox.payload, in audit_log.detail or in a log line. A ticket mail
--  says there is an update and where to read it.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  027 needs the tables below to exist already. If one is missing, the CALL
--  fails with a plain message naming it and nothing after this point runs,
--  so a half-built schema is not left behind. Run 007 and 012 first, then
--  run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_027`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_027`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(160);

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
        SET msg = CONCAT('027 is out of order. Run 007 and 012 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_027`();
DROP PROCEDURE `zz_handover_check_027`;


-- ----------------------------------------------------------------------------
-- 1. ticket
--    One row per task. TKT-014 on screen, generated from the id rather than
--    stored as a second counter, because two counters for one thing is one
--    of them being wrong. The same choice as escalation.reference in 017.
--
--    team_id is the scope anchor, a real column, written by the server from
--    the workspace the two people share and never from anything a browser
--    sent. It is what makes the workspace rule reach a ticket: lose the
--    shared workspace and the task leaves both lists, the same way the DM
--    does, without being deleted.
--
--    conversation_id is the DM the card goes in, and it is NULLABLE. Sir's
--    answer: a task can exist without a DM, it simply has no card. Part 3
--    fills this in; part 1 writes it when a DM is already there.
--
--    EVERY PERSON ON THIS ROW IS THE TWO-COLUMN SHAPE plus a generated key,
--    the same as `message` and `escalation`, so one helper turns a page of
--    keys into names whatever the row came from. A client may assign to an
--    employee and an employee to a client: that is what was asked for, and
--    the visibility fence is what keeps it from becoming a way to see
--    anything else.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `ticket` (
  `ticket_id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- MATCHES `team`.`team_id` FROM 007 EXACTLY: INT UNSIGNED.
  `team_id`           INT UNSIGNED NOT NULL,
  -- AND BIGINT UNSIGNED, MATCHING `conversation`.`conversation_id` FROM 012.
  -- Not INT: this file was written with one on the first pass and MySQL
  -- refused the whole CREATE with error 3780, "referencing column and
  -- referenced column are incompatible". A foreign key wants the same type,
  -- the same width and the same signedness, and conversations are counted
  -- in a BIGINT because messages are and a room is cheaper than a message.
  -- 017 reaches a conversation the same way, with the same type.
  `conversation_id`   BIGINT UNSIGNED NULL,

  `title`             VARCHAR(200)  NOT NULL,
  `description`       VARCHAR(4000) NULL,

  -- WHO ASSIGNED IT. Never updated after insert: see trg_ticket_roles_frozen.
  `assigner_type`     ENUM('employee','client_user') NOT NULL,
  `assigner_emp_id`   VARCHAR(20) NULL,
  `assigner_client_user_id` INT UNSIGNED NULL,

  -- WHO IT WAS ASSIGNED TO. One owner, and never updated after insert
  -- either. Correction 8: the owner never changes.
  `owner_type`        ENUM('employee','client_user') NOT NULL,
  `owner_emp_id`      VARCHAR(20) NULL,
  `owner_client_user_id` INT UNSIGNED NULL,

  -- WHO IS DOING IT. Starts as the owner, and only the owner may move it.
  -- This is the one of the three that does change.
  `worker_type`       ENUM('employee','client_user') NOT NULL,
  `worker_emp_id`     VARCHAR(20) NULL,
  `worker_client_user_id` INT UNSIGNED NULL,
  `worker_set_by`     VARCHAR(40) NULL,
  `worker_set_time`   DATETIME(3) NULL,

  -- THE ETA. A moment, and the zone it was typed in. See the header.
  `eta_ms`            BIGINT NOT NULL,
  `eta_zone`          VARCHAR(64) NOT NULL,
  `eta_set_by`        VARCHAR(40) NULL,
  `eta_set_time`      DATETIME(3) NULL,

  -- No 'open'. Correction 3.
  `status`            ENUM('in_progress','done','cancelled')
                        NOT NULL DEFAULT 'in_progress',

  `created_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `done_by`           VARCHAR(40) NULL,
  `done_time`         DATETIME(3) NULL,
  -- How many times the assigner put a Done one back to In progress.
  `reopened_count`    SMALLINT UNSIGNED NOT NULL DEFAULT 0,

  -- THE CANCEL REQUEST, on the row. The assigner asks and the owner
  -- answers; 'pending' is a request waiting. A declined request leaves the
  -- status at in_progress, which is why the answer is recorded here and not
  -- read off the status.
  `cancel_state`      ENUM('none','pending','accepted','declined')
                        NOT NULL DEFAULT 'none',
  `cancel_asked_by`   VARCHAR(40) NULL,
  `cancel_asked_time` DATETIME(3) NULL,
  `cancel_reason`     VARCHAR(1000) NULL,
  `cancel_answered_by`   VARCHAR(40) NULL,
  `cancel_answered_time` DATETIME(3) NULL,

  `updated_by`        VARCHAR(40) NULL,
  `updated_time`      DATETIME(3) NULL ON UPDATE CURRENT_TIMESTAMP(3),
  -- Here because every other table in dChat has one and a reader will look
  -- for it. NOTHING WRITES IT: sir's answer 7 is that a task cannot be
  -- deleted and Cancel is the way out. It is the escape hatch for a row
  -- created in error, by hand, and nothing more.
  `deleted_time`      DATETIME(3) NULL,

  `assigner_key`      VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `assigner_type`
                          WHEN 'employee' THEN CONCAT('e:', `assigner_emp_id`)
                          ELSE CONCAT('c:', `assigner_client_user_id`)
                        END
                      ) STORED,
  `owner_key`         VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `owner_type`
                          WHEN 'employee' THEN CONCAT('e:', `owner_emp_id`)
                          ELSE CONCAT('c:', `owner_client_user_id`)
                        END
                      ) STORED,
  `worker_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `worker_type`
                          WHEN 'employee' THEN CONCAT('e:', `worker_emp_id`)
                          ELSE CONCAT('c:', `worker_client_user_id`)
                        END
                      ) STORED,

  PRIMARY KEY (`ticket_id`),
  -- The three filters on the Tickets page: assigned by me, I own, I am
  -- working on. Each is one of these indexes, newest first.
  KEY `ix_ticket_assigner` (`assigner_key`, `status`, `ticket_id`),
  KEY `ix_ticket_owner`    (`owner_key`,    `status`, `ticket_id`),
  KEY `ix_ticket_worker`   (`worker_key`,   `status`, `ticket_id`),
  -- The workspace wall, and an admin listing a client's tasks.
  KEY `ix_ticket_team`     (`team_id`, `status`, `ticket_id`),
  -- The DM card, and the Tasks chip in part 3.
  KEY `ix_ticket_conv`     (`conversation_id`, `status`),
  -- The overdue sweeper in part 2 reads this one.
  KEY `ix_ticket_eta`      (`status`, `eta_ms`),

  CONSTRAINT `fk_ticket_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  CONSTRAINT `fk_ticket_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),

  CONSTRAINT `ck_ticket_assigner` CHECK (
    (`assigner_type` = 'employee'    AND `assigner_emp_id` IS NOT NULL AND `assigner_client_user_id` IS NULL) OR
    (`assigner_type` = 'client_user' AND `assigner_emp_id` IS NULL     AND `assigner_client_user_id` IS NOT NULL)
  ),
  CONSTRAINT `ck_ticket_owner` CHECK (
    (`owner_type` = 'employee'    AND `owner_emp_id` IS NOT NULL AND `owner_client_user_id` IS NULL) OR
    (`owner_type` = 'client_user' AND `owner_emp_id` IS NULL     AND `owner_client_user_id` IS NOT NULL)
  ),
  CONSTRAINT `ck_ticket_worker` CHECK (
    (`worker_type` = 'employee'    AND `worker_emp_id` IS NOT NULL AND `worker_client_user_id` IS NULL) OR
    (`worker_type` = 'client_user' AND `worker_emp_id` IS NULL     AND `worker_client_user_id` IS NOT NULL)
  ),

  -- An ETA in milliseconds. The floor rules out a date typed in seconds by
  -- mistake, which would land in 1970 and read as overdue forever.
  CONSTRAINT `ck_ticket_eta` CHECK (`eta_ms` > 1000000000000),

  -- The state and its stamps cannot disagree. A done ticket with no
  -- done_time would make every figure on the page wrong, and the place to
  -- refuse that is here rather than in whichever route remembers to.
  CONSTRAINT `ck_ticket_stamps` CHECK (
    (`status` = 'in_progress' AND `done_time` IS NULL) OR
    (`status` = 'done'        AND `done_time` IS NOT NULL) OR
    (`status` = 'cancelled')
  ),

  -- Cancelled means the owner accepted a request. Nothing else reaches it.
  CONSTRAINT `ck_ticket_cancel` CHECK (
    (`status` <> 'cancelled') OR (`cancel_state` = 'accepted')
  ),
  CONSTRAINT `ck_ticket_cancel_asked` CHECK (
    (`cancel_state` = 'none') OR (`cancel_asked_by` IS NOT NULL AND `cancel_asked_time` IS NOT NULL)
  ),
  CONSTRAINT `ck_ticket_cancel_answered` CHECK (
    (`cancel_state` IN ('none','pending')) OR
    (`cancel_answered_by` IS NOT NULL AND `cancel_answered_time` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. ticket_comment
--    The thread on the detail screen. Part 2 writes it; the table is here so
--    the schema is one file rather than three.
--
--    Visible to the same four people as the ticket, and never in an email:
--    decision 9 of the twelve, and CLAUDE.md on top of it.
--
--    Edited and deleted the way a message is: a stamp, not a removal, so a
--    reaction that pointed at it still points at something.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `ticket_comment` (
  `ticket_comment_id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- Same type as `ticket`.`ticket_id` above, which is what fk_ticket_comment_ticket needs.
  `ticket_id`         INT UNSIGNED NOT NULL,

  `author_type`       ENUM('employee','client_user') NOT NULL,
  `author_emp_id`     VARCHAR(20) NULL,
  `author_client_user_id` INT UNSIGNED NULL,

  `body`              VARCHAR(4000) NOT NULL,

  `created_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `edited_time`       DATETIME(3) NULL,
  `deleted_time`      DATETIME(3) NULL,

  `author_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `author_type`
                          WHEN 'employee' THEN CONCAT('e:', `author_emp_id`)
                          ELSE CONCAT('c:', `author_client_user_id`)
                        END
                      ) STORED,

  PRIMARY KEY (`ticket_comment_id`),
  KEY `ix_ticket_comment_ticket` (`ticket_id`, `ticket_comment_id`),
  KEY `ix_ticket_comment_author` (`author_key`),

  CONSTRAINT `fk_ticket_comment_ticket` FOREIGN KEY (`ticket_id`)
    REFERENCES `ticket` (`ticket_id`),

  CONSTRAINT `ck_ticket_comment_author` CHECK (
    (`author_type` = 'employee'    AND `author_emp_id` IS NOT NULL AND `author_client_user_id` IS NULL) OR
    (`author_type` = 'client_user' AND `author_emp_id` IS NULL     AND `author_client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 3. ticket_comment_reaction
--    Correction 6: task comments take emoji reactions, the same ones the
--    chat has. So this is message_reaction from 012 with one column renamed,
--    down to the utf8mb4_bin on the emoji.
--
--    bin, not unicode_ci, ON PURPOSE. Under a case-insensitive collation two
--    different emoji can compare equal and the unique key below would merge
--    them into one count. The chat's reactions learned that already.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `ticket_comment_reaction` (
  `ticket_comment_reaction_id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- Same type as `ticket_comment`.`ticket_comment_id` above.
  `ticket_comment_id` INT UNSIGNED NOT NULL,

  `member_type`       ENUM('employee','client_user') NOT NULL,
  `emp_id`            VARCHAR(20) NULL,
  `client_user_id`    INT UNSIGNED NULL,

  `emoji`             VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `created_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  `member_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `member_type`
                          WHEN 'employee' THEN CONCAT('e:', `emp_id`)
                          ELSE CONCAT('c:', `client_user_id`)
                        END
                      ) STORED,

  PRIMARY KEY (`ticket_comment_reaction_id`),
  -- One person, one of each emoji, on one comment. Pressing it again takes
  -- it off rather than adding a second.
  UNIQUE KEY `uq_ticket_comment_reaction` (`ticket_comment_id`, `member_key`, `emoji`),
  KEY `ix_ticket_comment_reaction_comment` (`ticket_comment_id`),

  CONSTRAINT `fk_ticket_comment_reaction_comment` FOREIGN KEY (`ticket_comment_id`)
    REFERENCES `ticket_comment` (`ticket_comment_id`),

  CONSTRAINT `ck_ticket_comment_reaction_member` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 4. THE TWO ROLES THAT NEVER CHANGE, ENFORCED HERE.
--
--    Correction 8 says the owner never changes, and the assigner never
--    changes by the same logic: both are facts about how the task came to
--    exist. Part 2 adds routes that hand the work on, mark it Done, reopen
--    it and cancel it, and every one of them is an UPDATE on this row. A
--    rule that lives only in those routes is a rule the next route forgets.
--
--    So it lives here. An UPDATE that moves an assigner or an owner column
--    is refused with a message that says which, whoever ran it and whatever
--    they ran it from, this file's author included.
--
--    The worker columns are deliberately not in here: the worker is the one
--    of the three that is meant to move.
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_ticket_roles_frozen`;
DELIMITER $$
CREATE TRIGGER `trg_ticket_roles_frozen`
BEFORE UPDATE ON `ticket`
FOR EACH ROW
BEGIN
    IF NOT (NEW.`assigner_type` <=> OLD.`assigner_type`
        AND NEW.`assigner_emp_id` <=> OLD.`assigner_emp_id`
        AND NEW.`assigner_client_user_id` <=> OLD.`assigner_client_user_id`) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'ticket.assigner never changes. Who raised a task is a fact about the past.';
    END IF;

    IF NOT (NEW.`owner_type` <=> OLD.`owner_type`
        AND NEW.`owner_emp_id` <=> OLD.`owner_emp_id`
        AND NEW.`owner_client_user_id` <=> OLD.`owner_client_user_id`) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'ticket.owner never changes. Handing the work over is not handing the task over.';
    END IF;
END$$
DELIMITER ;


-- ----------------------------------------------------------------------------
-- 5. WHAT THIS FILE DID.
--
--    Three tables and one trigger. No settings row: there is no EOD time
--    and no default ETA, both killed by correction 1 before they were ever
--    built. No UPDATE and no DELETE anywhere in this file, which is why
--    SQL_SAFE_UPDATES is never touched: there is nothing here for it to
--    guard, and turning a guard off around statements that do not need it
--    is how a session ends up unguarded.
-- ----------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN ('ticket','ticket_comment','ticket_comment_reaction'))
      AS `tables now there, of 3`,
    (SELECT COUNT(*) FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = DATABASE()
        AND TRIGGER_NAME = 'trg_ticket_roles_frozen')
      AS `role guard, of 1`,
    (SELECT COUNT(*) FROM `ticket`) AS `tickets so far`;
