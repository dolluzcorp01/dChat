-- ============================================================================
--  dChat handover 012: the PHASE 2 tables. Conversations, messages, files,
--  threads, reactions, mentions, pins, saved messages, receipts and drafts.
--
--  SAFE TO RUN TWICE: yes. Every object is CREATE TABLE IF NOT EXISTS and
--  nothing in here inserts a row. A second run adds nothing and destroys
--  nothing. It will NOT upgrade a table you have already created and since
--  changed by hand; that would be a later file.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE in `dchat`. The
--  application account `dchat_app` already holds SELECT, INSERT, UPDATE and
--  DELETE on `dchat`.*, granted by 007, so these ten tables are covered the
--  moment they exist and this file grants nothing further.
--
--  NEEDS 007 AND 008 FIRST. Every table here points at `team`, and three
--  point at `client_user`.
--
--  WHY THE NUMBER IS 012 AND NOT 008. The header of 007 says the phase 2
--  tables ship as 008. That was written before 008, 009, 010 and 011 were
--  taken by other work. 008 is the client domain table. This file is the one
--  007 was talking about.
--
--  WHAT IS AND IS NOT HERE.
--  Here: everything needed to hold a conversation and the messages in it.
--  Not here: escalations, calls, presence, notifications, bots and webhooks.
--  Those are phases 3 and 5 and get their own files, for the reason 007 gave
--  for not creating these ten early - a table nobody can yet explain is a
--  table nobody maintains.
--
--  THE SCOPE ANCHOR IS team_id, AND IT IS ON `conversation`.
--  CLAUDE.md: a client must never read, search, download, call or receive
--  events from another team. Every table below reaches its team through
--  `conversation.team_id` and through nothing else, so there is one join to
--  get right rather than ten. No table here repeats team_id as a convenience
--  column: a second copy is a second thing that can disagree with the first,
--  and the one it would disagree about is who may read a message.
--
--  COLLATION: utf8mb4_unicode_ci everywhere, for the reason 007 gives - any
--  column compared against dadmin.employee.emp_id must match its collation or
--  MySQL refuses the join. Two columns are deliberately utf8mb4_bin and both
--  say why at the column.
--
--  THIS FILE CREATES THE PLACE MESSAGE TEXT WILL LIVE. It contains none.
--  No seed rows, no demo conversation, no example body. Nothing in dChat ever
--  puts message text, a file name, an OTP, a token or a patient detail into a
--  log, an email or an audit row, and that rule starts by not writing any
--  here.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  012 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  Run 007 first, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_012`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_012`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'team' AS n
      UNION SELECT 'client_user'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('012 is out of order. Run 007 first. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_012`();
DROP PROCEDURE `zz_handover_check_012`;

-- ----------------------------------------------------------------------------
-- 1. conversation
--    A channel, a group DM or a one-to-one DM. All three in one table,
--    because every read, every write and every socket event treats them
--    identically once scope is settled, and the moment they stop being one
--    table is the moment a check gets written for two of the three.
--
--    team_id is NOT NULL for all three kinds, including DMs. A DM belongs to
--    the team the two people share, so a DM is inside the scope wall rather
--    than beside it. Two people in two teams together get two DMs, which is
--    the honest answer: the conversation a client sees inside their team must
--    not carry messages from somewhere they cannot see.
--
--    is_private only means anything for a channel. A group and a DM are
--    private by definition, and the CHECK below refuses a row that claims
--    otherwise, so no query has to ask what a public DM would mean.
--
--    dm_key is how MySQL refuses a second DM between the same two people in
--    the same team. The application writes the two member keys sorted and
--    joined with a pipe, for example "c:12|e:DOL101". It is NULL for a
--    channel and for a group, and the unique key below ignores NULLs, so only
--    DMs are constrained. Sorted, so the pair is one value whoever opens it
--    first: without that, two people pressing message at the same moment get
--    two conversations and each sees half the history.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `conversation` (
  `conversation_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `team_id`         INT UNSIGNED    NOT NULL,
  `kind`            ENUM('channel','group','dm') NOT NULL,
  `name`            VARCHAR(120) NULL,
  `topic`           VARCHAR(255) NULL,
  `is_private`      TINYINT(1)   NOT NULL DEFAULT 0,
  `dm_key`          VARCHAR(90)  NULL,
  `last_message_id` BIGINT UNSIGNED NULL,
  `last_message_time` DATETIME(3) NULL,
  `created_by`      VARCHAR(40)  NULL,
  `created_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`      VARCHAR(40)  NULL,
  `updated_time`    DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  `archived_by`     VARCHAR(40)  NULL,
  `archived_time`   DATETIME(3)  NULL,
  `deleted_time`    DATETIME(3)  NULL,
  PRIMARY KEY (`conversation_id`),
  UNIQUE KEY `uq_conversation_dm` (`team_id`, `dm_key`),
  KEY `ix_conversation_team` (`team_id`, `kind`, `deleted_time`),
  -- The sidebar's order: most recently spoken in, first.
  KEY `ix_conversation_recent` (`team_id`, `last_message_time`),
  CONSTRAINT `fk_conversation_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  -- A channel is named. A DM never is: its name is whoever is in it, read
  -- live, so a renamed person is not stale in somebody's sidebar forever.
  CONSTRAINT `ck_conversation_name` CHECK (
    (`kind` = 'channel' AND `name` IS NOT NULL AND `dm_key` IS NULL) OR
    (`kind` = 'group'   AND `dm_key` IS NULL) OR
    (`kind` = 'dm'      AND `name` IS NULL AND `dm_key` IS NOT NULL)
  ),
  -- A group and a DM are private, always. Only a channel has the choice.
  CONSTRAINT `ck_conversation_private` CHECK (
    `kind` = 'channel' OR `is_private` = 1
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. conversation_member
--    Who is in a conversation, and everything that is true of one person's
--    view of it: where they have read up to, whether it is muted, starred,
--    and where they have dragged it in the sidebar.
--
--    Same two-kinds-one-table shape as team_member, same generated member_key
--    carrying the same 'e:' and 'c:' prefixes, so the two tables can be
--    compared without translating between them. The prefixes also feed
--    conversation.dm_key.
--
--    BEING IN THIS TABLE IS NOT PERMISSION. Team membership is, and it is
--    read fresh from team_member on every request and every socket event.
--    A row here is a conversation somebody joined; it says nothing about
--    whether they are still in the team, and a check that stopped here would
--    keep a removed client reading for as long as the row survived.
--
--    last_read_message_id has NO foreign key, deliberately. Retention
--    eventually deletes old messages, and an FK would either block that purge
--    or quietly follow it into this table. A dangling id here is harmless:
--    the unread count reads "newer than this id", and an id that no longer
--    exists still answers that correctly.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `conversation_member` (
  `conv_member_id`   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id`  BIGINT UNSIGNED NOT NULL,
  `member_type`      ENUM('employee','client_user') NOT NULL,
  `emp_id`           VARCHAR(20)  NULL,
  `client_user_id`   INT UNSIGNED NULL,
  `role`             ENUM('owner','member') NOT NULL DEFAULT 'member',
  -- Set when an admin was put here by a rule rather than by a person, the
  -- way team_member.auto_added works. The screen says "Always in" and this
  -- is what makes that true in the data as well as on the screen.
  `auto_added`       TINYINT(1)   NOT NULL DEFAULT 0,
  `last_read_message_id` BIGINT UNSIGNED NULL,
  `last_read_time`   DATETIME(3)  NULL,
  `muted_until`      DATETIME(3)  NULL,
  `is_starred`       TINYINT(1)   NOT NULL DEFAULT 0,
  `sort_order`       INT          NOT NULL DEFAULT 0,
  `notify_pref`      ENUM('all','mentions','none') NOT NULL DEFAULT 'all',
  `added_by`         VARCHAR(40)  NULL,
  `added_time`       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`       VARCHAR(40)  NULL,
  `removed_time`     DATETIME(3)  NULL,
  `member_key`       VARCHAR(40) GENERATED ALWAYS AS (
                       IF(`member_type` = 'employee',
                          CONCAT('e:', `emp_id`),
                          CONCAT('c:', `client_user_id`))
                     ) STORED,
  PRIMARY KEY (`conv_member_id`),
  UNIQUE KEY `uq_conversation_member` (`conversation_id`, `member_key`),
  KEY `ix_conv_member_emp`    (`emp_id`, `removed_time`),
  KEY `ix_conv_member_client` (`client_user_id`, `removed_time`),
  CONSTRAINT `fk_conv_member_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_conv_member_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_conv_member_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 3. message
--    One message. The table this whole application exists to fill.
--
--    TWO COPIES OF THE BODY, ON PURPOSE.
--    body_html is what is shown: sanitized on the way in and sanitized again
--    on the way out, because a column that was safe when it was written is
--    only as safe as every path that has written to it since.
--    body_text is the same message with the markup taken out. It exists for
--    search, because FULLTEXT over HTML matches tag names and attribute
--    values, so a search for "strong" would find every bold message ever
--    sent. It is also what a notification counts words in without ever
--    quoting them.
--
--    sender_type carries a third value the member tables do not have:
--    'system'. A system message ("X added Y", "this channel was archived")
--    has no sender, and the CHECK requires both id columns to be NULL for
--    one. Without that value, a system line would have to borrow the id of
--    whoever triggered it and would then read as something a person said.
--
--    client_nonce IS WHAT MAKES A RETRY SAFE. The front end sends optimistically
--    and the socket can drop between the insert and the ack, so the obvious
--    behaviour - resend on no ack - would double-post. The sender generates a
--    nonce per composed message, the unique key below refuses the second
--    insert, and the server answers the retry with the message already
--    stored. One message, however many times the network lost the answer.
--
--    parent_message_id gives threads. A reply has a parent; a parent has no
--    parent. Two levels only, because the right panel in F1 draws two, and
--    a third level would have nowhere to be shown.
--
--    DELETE IS SOFT AND THE ROW STAYS. "This message was deleted" has to be
--    drawable, the thread it was in has to keep its shape, and the audit
--    trail has to stay honest. deleted_by records who, which is not always
--    the sender: an admin deleting somebody else's message is a different
--    event from somebody retracting their own, and the two must be told
--    apart afterwards.
--
--    transcript is reserved for voice notes and is NULL for everything else,
--    per v6: schema ready for a transcript field later. Nothing reads or
--    writes it yet.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message` (
  `message_id`        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id`   BIGINT UNSIGNED NOT NULL,
  `sender_type`       ENUM('employee','client_user','system') NOT NULL,
  `sender_emp_id`     VARCHAR(20)  NULL,
  `sender_client_user_id` INT UNSIGNED NULL,
  `kind`              ENUM('text','voice','file','call','system') NOT NULL DEFAULT 'text',
  `body_html`         MEDIUMTEXT NULL,
  `body_text`         MEDIUMTEXT NULL,
  `parent_message_id` BIGINT UNSIGNED NULL,
  `reply_count`       INT UNSIGNED NOT NULL DEFAULT 0,
  `last_reply_time`   DATETIME(3)  NULL,
  `attachment_count`  TINYINT UNSIGNED NOT NULL DEFAULT 0,
  -- Set when a message was forwarded, so "forwarded" can be drawn. The
  -- original is named rather than copied, and no foreign key, for the same
  -- retention reason as last_read_message_id.
  `forwarded_from_id` BIGINT UNSIGNED NULL,
  -- utf8mb4_bin: an idempotency key is compared byte for byte or it is not
  -- an idempotency key. Under a case-insensitive collation two nonces that
  -- differ only in case would collide and the second message would vanish.
  `client_nonce`      VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  `transcript`        MEDIUMTEXT NULL,
  `created_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `edited_time`       DATETIME(3) NULL,
  `deleted_by`        VARCHAR(40) NULL,
  `deleted_time`      DATETIME(3) NULL,
  `sender_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `sender_type`
                          WHEN 'employee'    THEN CONCAT('e:', `sender_emp_id`)
                          WHEN 'client_user' THEN CONCAT('c:', `sender_client_user_id`)
                          ELSE 'system'
                        END
                      ) STORED,
  PRIMARY KEY (`message_id`),
  -- The retry guard. Scoped to the conversation and the sender, so two
  -- people cannot collide and one person cannot be blocked by their own
  -- nonce from a different room.
  UNIQUE KEY `uq_message_nonce` (`conversation_id`, `sender_key`, `client_nonce`),
  -- Cursor pagination reads this: newest first within one conversation,
  -- walking backwards by message_id. message_id is the cursor, and it is
  -- the sequence number the ack carries back to the sender.
  KEY `ix_message_cursor` (`conversation_id`, `message_id`),
  KEY `ix_message_thread` (`parent_message_id`, `message_id`),
  KEY `ix_message_sender` (`sender_key`, `created_time`),
  -- Retention sweeps by age, across conversations.
  KEY `ix_message_age`    (`created_time`),
  CONSTRAINT `fk_message_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_message_parent` FOREIGN KEY (`parent_message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `ck_message_sender` CHECK (
    (`sender_type` = 'employee'    AND `sender_emp_id` IS NOT NULL AND `sender_client_user_id` IS NULL) OR
    (`sender_type` = 'client_user' AND `sender_emp_id` IS NULL     AND `sender_client_user_id` IS NOT NULL) OR
    (`sender_type` = 'system'      AND `sender_emp_id` IS NULL     AND `sender_client_user_id` IS NULL)
  ),
  -- Search reads body_text. See the note at the top of the table for why it
  -- is not body_html, and the checks at the foot of this file for the word
  -- length MySQL will and will not index.
  FULLTEXT KEY `ft_message_body` (`body_text`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 4. message_attachment
--    A file or a voice note hanging off a message. Several per message, per
--    v6: multiple files per message.
--
--    storage_key is a path into private storage and NOTHING ELSE. It is
--    never a URL and never served. A reader is given a short-lived signed URL
--    minted after a permission check, so the key alone opens nothing, and a
--    key that leaked grants no access.
--
--    original_name IS A FILE NAME AND FILE NAMES ARE SENSITIVE. CLAUDE.md
--    forbids a file name in any email or log, and a file name in this
--    business can carry a client, a condition or a person. It is stored
--    because the reader has to see what they are downloading. It goes
--    nowhere else: not into mail_outbox.payload, not into audit_log.detail,
--    not into a log line.
--
--    checksum_sha256 is for deduplication and for proving the bytes served
--    are the bytes stored. scan_status is written by the virus scanner that
--    stays switched off until the server RAM upgrade, so every row says
--    'skipped' today and says it truthfully, rather than 'clean' about a
--    file nothing has looked at.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_attachment` (
  `attachment_id`   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`      BIGINT UNSIGNED NOT NULL,
  `storage_key`     VARCHAR(255) NOT NULL,
  `original_name`   VARCHAR(255) NOT NULL,
  `mime_type`       VARCHAR(120) NOT NULL,
  `size_bytes`      BIGINT UNSIGNED NOT NULL,
  `checksum_sha256` CHAR(64) NULL,
  `width_px`        INT UNSIGNED NULL,
  `height_px`       INT UNSIGNED NULL,
  -- Voice notes only. waveform is a short array of amplitudes for the bar
  -- drawing, never audio and never a transcript.
  `duration_ms`     INT UNSIGNED NULL,
  `waveform`        JSON NULL,
  `scan_status`     ENUM('skipped','pending','clean','infected') NOT NULL DEFAULT 'skipped',
  `scan_time`       DATETIME(3) NULL,
  `created_time`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `deleted_time`    DATETIME(3) NULL,
  PRIMARY KEY (`attachment_id`),
  UNIQUE KEY `uq_attachment_storage_key` (`storage_key`),
  KEY `ix_attachment_message` (`message_id`),
  KEY `ix_attachment_checksum` (`checksum_sha256`),
  CONSTRAINT `fk_attachment_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 5. message_reaction
--    One row per person per emoji per message. Removing a reaction deletes
--    the row: a reaction has no history worth keeping and an undo flag here
--    would double the rows on the hottest small table in the schema.
--
--    emoji is utf8mb4_bin. Under utf8mb4_unicode_ci several distinct emoji
--    compare equal, so the unique key would refuse a second, different
--    reaction from the same person and the first one they picked would be
--    the only one they could ever give.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_reaction` (
  `reaction_id`    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`     BIGINT UNSIGNED NOT NULL,
  `member_type`    ENUM('employee','client_user') NOT NULL,
  `emp_id`         VARCHAR(20)  NULL,
  `client_user_id` INT UNSIGNED NULL,
  `emoji`          VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `created_time`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `member_key`     VARCHAR(40) GENERATED ALWAYS AS (
                     IF(`member_type` = 'employee',
                        CONCAT('e:', `emp_id`),
                        CONCAT('c:', `client_user_id`))
                   ) STORED,
  PRIMARY KEY (`reaction_id`),
  UNIQUE KEY `uq_message_reaction` (`message_id`, `member_key`, `emoji`),
  KEY `ix_reaction_message` (`message_id`),
  CONSTRAINT `fk_reaction_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `fk_reaction_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_reaction_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 6. message_mention
--    Who a message named. Written once when the message is sent, so the
--    mention badge and the unread-mention email do not have to search message
--    bodies for an at sign.
--
--    Three kinds. 'person' names somebody and carries their id. 'channel' and
--    'here' name everybody and carry no id, because resolving them at send
--    time would freeze the membership of the moment: somebody added an hour
--    later should see the badge, and somebody removed should not.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_mention` (
  `mention_id`     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`     BIGINT UNSIGNED NOT NULL,
  `mention_type`   ENUM('person','channel','here') NOT NULL,
  `member_type`    ENUM('employee','client_user') NULL,
  `emp_id`         VARCHAR(20)  NULL,
  `client_user_id` INT UNSIGNED NULL,
  `created_time`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `mention_key`    VARCHAR(40) GENERATED ALWAYS AS (
                     CASE `mention_type`
                       WHEN 'person' THEN IF(`member_type` = 'employee',
                                             CONCAT('e:', `emp_id`),
                                             CONCAT('c:', `client_user_id`))
                       ELSE CONCAT('@', `mention_type`)
                     END
                   ) STORED,
  PRIMARY KEY (`mention_id`),
  UNIQUE KEY `uq_message_mention` (`message_id`, `mention_key`),
  KEY `ix_mention_person` (`mention_key`, `created_time`),
  CONSTRAINT `fk_mention_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `fk_mention_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_mention_target` CHECK (
    (`mention_type` = 'person' AND `member_type` IS NOT NULL AND
      ((`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
       (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL))
    ) OR
    (`mention_type` <> 'person' AND `member_type` IS NULL AND
      `emp_id` IS NULL AND `client_user_id` IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 7. message_pin
--    A pinned message. Pinning is a property of the conversation rather than
--    of one person, so there is one row per message however many people see
--    it, and unpinning is soft: who pinned a thing and who took it down is
--    worth keeping.
--
--    conversation_id is stored here, and it is the one place this file
--    repeats it, because the pinned list is read per conversation on every
--    open and the alternative is joining through message to find the room a
--    pin is in. The application writes it from the message it is pinning,
--    never from the request.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_pin` (
  `pin_id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`      BIGINT UNSIGNED NOT NULL,
  `conversation_id` BIGINT UNSIGNED NOT NULL,
  `pinned_by`       VARCHAR(40) NOT NULL,
  `pinned_time`     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `unpinned_by`     VARCHAR(40) NULL,
  `unpinned_time`   DATETIME(3) NULL,
  PRIMARY KEY (`pin_id`),
  UNIQUE KEY `uq_message_pin` (`message_id`),
  KEY `ix_pin_conversation` (`conversation_id`, `unpinned_time`),
  CONSTRAINT `fk_pin_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `fk_pin_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 8. message_saved
--    One person's bookmark. Unlike a pin this is private: nobody else can
--    see what somebody saved, and no screen exposes it.
--
--    Unsaving deletes the row. A bookmark has no history anybody wants, and
--    keeping a trail of what a person privately marked and then unmarked is
--    the opposite of what this table is for.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_saved` (
  `saved_id`       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`     BIGINT UNSIGNED NOT NULL,
  `member_type`    ENUM('employee','client_user') NOT NULL,
  `emp_id`         VARCHAR(20)  NULL,
  `client_user_id` INT UNSIGNED NULL,
  `note`           VARCHAR(255) NULL,
  `created_time`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `member_key`     VARCHAR(40) GENERATED ALWAYS AS (
                     IF(`member_type` = 'employee',
                        CONCAT('e:', `emp_id`),
                        CONCAT('c:', `client_user_id`))
                   ) STORED,
  PRIMARY KEY (`saved_id`),
  UNIQUE KEY `uq_message_saved` (`message_id`, `member_key`),
  KEY `ix_saved_member` (`member_key`, `created_time`),
  CONSTRAINT `fk_saved_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `fk_saved_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_saved_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 9. message_receipt
--    "Seen by" in a group, and "played" on a voice note.
--
--    NOT ONE ROW PER MESSAGE PER READER, AND THIS IS THE IMPORTANT PART.
--    Doing that would make this table the largest in the database by a wide
--    margin - members times messages - and it would be written on every
--    scroll. Unread counts and "jump to first unread" do not read this at
--    all: they read conversation_member.last_read_message_id, which is one
--    row per person per conversation and answers "newer than this" in one
--    comparison.
--
--    What is written here is only what that cannot answer:
--      - who has seen a particular message, for the "seen by" line F1 draws
--        on a group message, written when that line is actually asked for
--      - played_time on a voice note, which is a different event from having
--        seen it and cannot be derived from a read pointer
--
--    So a row here is deliberate, not automatic. If a future change starts
--    inserting one per message per reader, this table needs rethinking
--    before that ships, not after.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `message_receipt` (
  `receipt_id`     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `message_id`     BIGINT UNSIGNED NOT NULL,
  `member_type`    ENUM('employee','client_user') NOT NULL,
  `emp_id`         VARCHAR(20)  NULL,
  `client_user_id` INT UNSIGNED NULL,
  `read_time`      DATETIME(3) NULL,
  `played_time`    DATETIME(3) NULL,
  `member_key`     VARCHAR(40) GENERATED ALWAYS AS (
                     IF(`member_type` = 'employee',
                        CONCAT('e:', `emp_id`),
                        CONCAT('c:', `client_user_id`))
                   ) STORED,
  PRIMARY KEY (`receipt_id`),
  UNIQUE KEY `uq_message_receipt` (`message_id`, `member_key`),
  KEY `ix_receipt_message` (`message_id`),
  CONSTRAINT `fk_receipt_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),
  CONSTRAINT `fk_receipt_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_receipt_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 10. draft
--     What somebody typed and did not send, per conversation, per person.
--     One row, overwritten: a draft has no history and nobody wants to be
--     shown the thing they decided against.
--
--     THIS HOLDS UNSENT MESSAGE TEXT, which makes it the one table here that
--     is sensitive without anybody having pressed send. It is read by its
--     owner and by nothing else - no admin screen, no export, no DM review,
--     no escalation. Retention deletes a draft the same as a message.
--
--     parent_message_id is set when the draft is a thread reply, so the right
--     panel reopens on the half-finished answer rather than losing it.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `draft` (
  `draft_id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `conversation_id`   BIGINT UNSIGNED NOT NULL,
  `member_type`       ENUM('employee','client_user') NOT NULL,
  `emp_id`            VARCHAR(20)  NULL,
  `client_user_id`    INT UNSIGNED NULL,
  `parent_message_id` BIGINT UNSIGNED NULL,
  `body_html`         MEDIUMTEXT NULL,
  `body_text`         MEDIUMTEXT NULL,
  `updated_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                        ON UPDATE CURRENT_TIMESTAMP(3),
  `member_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        IF(`member_type` = 'employee',
                           CONCAT('e:', `emp_id`),
                           CONCAT('c:', `client_user_id`))
                      ) STORED,
  -- A draft in the room and a draft in a thread inside it are two drafts.
  -- 0 stands in for "not a thread", because a NULL in a unique key does not
  -- collide and the room draft would then be savable twice.
  `thread_key`        BIGINT UNSIGNED GENERATED ALWAYS AS (
                        IFNULL(`parent_message_id`, 0)
                      ) STORED,
  PRIMARY KEY (`draft_id`),
  UNIQUE KEY `uq_draft` (`conversation_id`, `member_key`, `thread_key`),
  CONSTRAINT `fk_draft_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_draft_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  CONSTRAINT `ck_draft_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ============================================================================
--  Checks. Read all five answers.
-- ============================================================================

-- 1. Expect 25 tables now: the 13 from 007, client_domain from 008,
--    admin_page_visit from 011, and the 10 created here.
SELECT COUNT(*) AS tables_total
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_TYPE` = 'BASE TABLE';

-- 2. Expect all ten of these, and no missing row.
SELECT `TABLE_NAME`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat'
  AND `TABLE_NAME` IN ('conversation','conversation_member','message',
                       'message_attachment','message_reaction','message_mention',
                       'message_pin','message_saved','message_receipt','draft')
ORDER BY `TABLE_NAME`;

-- 3. Expect one row: the FULLTEXT index on message.body_text. Search does
--    not work without it, and adding it to a full table later is far slower
--    than creating it with the table, which is why it is here on day one.
SELECT `TABLE_NAME`, `INDEX_NAME`, `COLUMN_NAME`, `INDEX_TYPE`
FROM `information_schema`.`STATISTICS`
WHERE `TABLE_SCHEMA` = 'dchat' AND `INDEX_TYPE` = 'FULLTEXT';

-- 4. The shortest word FULLTEXT will index, and the stopword list.
--    EXPECT 3. It means a search for "ER" or "CT" finds nothing, whatever is
--    in the messages, and the application has to say so rather than return an
--    empty list that reads as "never mentioned". Do not change this to suit
--    one search: it is server wide and rebuilding every index in MySQL is the
--    price. Report the number you see.
SHOW VARIABLES LIKE 'innodb_ft_min_token_size';
SHOW VARIABLES LIKE 'innodb_ft_enable_stopword';

-- 5. Expect NO ROWS. Any other collation here will fail the first time one of
--    these tables is compared against dadmin.employee.emp_id. The two
--    deliberate utf8mb4_bin columns are message.client_nonce and
--    message_reaction.emoji, and neither is ever compared against an emp_id.
SELECT `TABLE_NAME`, `TABLE_COLLATION`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_COLLATION` <> 'utf8mb4_unicode_ci';
