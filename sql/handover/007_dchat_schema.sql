-- ============================================================================
--  dChat handover 007: creates the dchat database and its PHASE 1 tables.
--
--  SAFE TO RUN TWICE: yes. Every object is CREATE ... IF NOT EXISTS, so a
--  second run adds nothing and destroys nothing. It will NOT upgrade a table
--  you have already created and since changed; that would be a later file.
--
--  RUN AGAINST: your LOCAL MySQL. Never production. This file creates a
--  database, so run it as root.
--
--  WHAT IS AND IS NOT HERE.
--  Phase 1 is sign-in, access and setup. This file creates the 13 tables
--  those need. The conversation, message, escalation, call, presence and
--  notification tables from section 5.1 of the plan are phase 2 and ship as
--  008. Creating them now would mean 30 empty tables nobody can explain.
--
--  COLLATION: utf8mb4_unicode_ci everywhere, chosen deliberately.
--  dadmin.employee.emp_id is utf8mb4_unicode_ci while the dadmin dump default
--  is utf8mb4_0900_ai_ci. Any dChat column that is compared against an emp_id
--  must match it, or MySQL raises "Illegal mix of collations" the first time
--  the two databases meet in one query.
--
--  SOFT DELETE: deleted_time on anything a person can remove. Nothing is
--  hard deleted, so "undo" is always possible and the audit trail stays
--  honest.
--
--  NO PATIENT DATA, NO MESSAGE TEXT anywhere in this file. The two JSON
--  columns (audit_log.detail and mail_outbox.payload) carry identifiers and
--  template variables only. That is a rule, not a preference, and the
--  comments on those tables repeat it.
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `dchat`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS POINTED AT THE WRONG DATABASE
--
--  007 is the first dchat file and depends on no table, but it does depend
--  on being run inside `dchat`. If the USE line above did not take, this
--  CALL fails and nothing after it runs.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_007`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_007`()
BEGIN
    IF DATABASE() <> 'dchat' THEN
        SIGNAL SQLSTATE '45000'
           SET MESSAGE_TEXT = '007 must be run inside the dchat database.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_007`();
DROP PROCEDURE `zz_handover_check_007`;

-- ----------------------------------------------------------------------------
-- 1. client
--    A client company as dChat knows it. depr_client_id is the optional link
--    to the dEpr record; it is nullable because a client can exist in dChat
--    before anybody adds it to dEpr, and dChat must never write to dEpr to
--    create one.
--
--    KNOWN LIMIT, RAISED RATHER THAN HIDDEN: allowed_email_domain is a single
--    domain, which is what the approved plan says. A client with two domains
--    (say acme.com and acme.co.uk) cannot be expressed. If that is real, this
--    becomes a small child table before invites are built. Flagged for a
--    decision.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `client` (
  `client_id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `depr_client_id`       VARCHAR(20)  NULL,
  `name`                 VARCHAR(160) NOT NULL,
  `short_code`           VARCHAR(20)  NOT NULL,
  `allowed_email_domain` VARCHAR(100) NULL,
  `status`               ENUM('active','suspended','archived') NOT NULL DEFAULT 'active',
  `created_by`           VARCHAR(40)  NULL,
  `created_time`         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`           VARCHAR(40)  NULL,
  `updated_time`         DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_time`         DATETIME(3)  NULL,
  PRIMARY KEY (`client_id`),
  UNIQUE KEY `uq_client_short_code` (`short_code`),
  UNIQUE KEY `uq_client_depr`       (`depr_client_id`),
  KEY `ix_client_status` (`status`, `deleted_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 2. team
--    One team is one workspace. This is the unit every query is scoped to.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `team` (
  `team_id`      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_id`    INT UNSIGNED NOT NULL,
  `name`         VARCHAR(120) NOT NULL,
  `lead_emp_id`  VARCHAR(20)  NULL,
  `status`       ENUM('active','archived') NOT NULL DEFAULT 'active',
  `created_by`   VARCHAR(40)  NULL,
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`   VARCHAR(40)  NULL,
  `updated_time` DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_time` DATETIME(3)  NULL,
  PRIMARY KEY (`team_id`),
  UNIQUE KEY `uq_team_name_per_client` (`client_id`, `name`),
  KEY `ix_team_status` (`client_id`, `status`, `deleted_time`),
  CONSTRAINT `fk_team_client` FOREIGN KEY (`client_id`)
    REFERENCES `client` (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 3. client_user
--    dChat's own account for a client-side person. Separate from
--    depr.stakeholders on purpose: dEpr is read only, and a dChat client user
--    needs a password hash and a revoke timestamp that dEpr has nowhere to
--    put.
--
--    password_hash is NULL until the person sets one after their first OTP.
--    sessions_revoked_at is the client-side twin of
--    dadmin.login_session_revoke: setting it ends every REST session and
--    every open socket for that person within 60 seconds. Revoke, Block and
--    Deactivate all set it.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `client_user` (
  `client_user_id`       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_id`            INT UNSIGNED NOT NULL,
  `depr_stakeholder_id`  VARCHAR(10)  NULL,
  `email`                VARCHAR(180) NOT NULL,
  `first_name`           VARCHAR(60)  NOT NULL DEFAULT '',
  `last_name`            VARCHAR(60)  NOT NULL DEFAULT '',
  `password_hash`        VARCHAR(255) NULL,
  `status`               ENUM('invited','active','deactivated','blocked') NOT NULL DEFAULT 'invited',
  `sessions_revoked_at`  DATETIME(3)  NULL,
  `last_login_time`      DATETIME(3)  NULL,
  `created_by`           VARCHAR(40)  NULL,
  `created_time`         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`           VARCHAR(40)  NULL,
  `updated_time`         DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  `deleted_time`         DATETIME(3)  NULL,
  PRIMARY KEY (`client_user_id`),
  UNIQUE KEY `uq_client_user_email` (`email`),
  KEY `ix_client_user_client` (`client_id`, `status`, `deleted_time`),
  CONSTRAINT `fk_client_user_client` FOREIGN KEY (`client_id`)
    REFERENCES `client` (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 4. team_member
--    Employees and client users in the same table, because team scope has to
--    be answered in one query and a union of two tables on every event is a
--    cost paid forever.
--
--    member_key is generated so one unique key covers both kinds. Re-adding
--    somebody who was removed clears removed_time rather than inserting a
--    second row, which is why the key does not include it.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `team_member` (
  `team_member_id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `team_id`        INT UNSIGNED NOT NULL,
  `member_type`    ENUM('employee','client_user') NOT NULL,
  `emp_id`         VARCHAR(20)  NULL,
  `client_user_id` INT UNSIGNED NULL,
  `can_invite`     TINYINT(1)   NOT NULL DEFAULT 0,
  `auto_added`     TINYINT(1)   NOT NULL DEFAULT 0,
  `added_by`       VARCHAR(40)  NULL,
  `added_time`     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`     VARCHAR(40)  NULL,
  `removed_time`   DATETIME(3)  NULL,
  `member_key`     VARCHAR(40) GENERATED ALWAYS AS (
                     IF(`member_type` = 'employee',
                        CONCAT('e:', `emp_id`),
                        CONCAT('c:', `client_user_id`))
                   ) STORED,
  PRIMARY KEY (`team_member_id`),
  UNIQUE KEY `uq_team_member` (`team_id`, `member_key`),
  KEY `ix_team_member_emp`    (`emp_id`, `removed_time`),
  KEY `ix_team_member_client` (`client_user_id`, `removed_time`),
  CONSTRAINT `fk_team_member_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  CONSTRAINT `fk_team_member_client_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`),
  -- Exactly one of the two id columns, never both and never neither.
  CONSTRAINT `ck_team_member_one_id` CHECK (
    (`member_type` = 'employee'    AND `emp_id` IS NOT NULL AND `client_user_id` IS NULL) OR
    (`member_type` = 'client_user' AND `emp_id` IS NULL     AND `client_user_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 5. client_user_otp
--    Mirrors dadmin.login_otp, kept in dchat because a client user has no
--    emp_id and does not belong in a dadmin table.
--    Codes are bcrypt hashed, never stored or logged in the clear.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `client_user_otp` (
  `otp_id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_user_id` INT UNSIGNED NOT NULL,
  `email`          VARCHAR(180) NOT NULL,
  `purpose`        ENUM('first_sign_in','sign_in','password_reset') NOT NULL,
  `otp_hash`       VARCHAR(255) NOT NULL,
  `expires_at`     DATETIME     NOT NULL,
  `attempts`       TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `created_time`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`otp_id`),
  UNIQUE KEY `uq_client_user_otp` (`client_user_id`, `purpose`),
  KEY `ix_client_user_otp_expiry` (`expires_at`),
  CONSTRAINT `fk_client_user_otp_user` FOREIGN KEY (`client_user_id`)
    REFERENCES `client_user` (`client_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 6. client_invite
--    72 hour expiry. The token is hashed, so a leaked database row cannot be
--    turned back into a working invite link.
--    replaced_invite_id links a resend to what it superseded, so "resend"
--    does not lose the history of who was invited when.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `client_invite` (
  `invite_id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `team_id`               INT UNSIGNED NOT NULL,
  `email`                 VARCHAR(180) NOT NULL,
  `invited_by`            VARCHAR(40)  NOT NULL,
  `token_hash`            VARCHAR(255) NOT NULL,
  `expires_at`            DATETIME     NOT NULL,
  `status`                ENUM('sent','joined','expired','revoked','blocked') NOT NULL DEFAULT 'sent',
  `replaced_invite_id`    INT UNSIGNED NULL,
  `joined_client_user_id` INT UNSIGNED NULL,
  `joined_time`           DATETIME(3)  NULL,
  `created_time`          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`            VARCHAR(40)  NULL,
  `updated_time`          DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`invite_id`),
  UNIQUE KEY `uq_client_invite_token` (`token_hash`),
  KEY `ix_client_invite_team`   (`team_id`, `status`),
  KEY `ix_client_invite_email`  (`email`, `status`),
  KEY `ix_client_invite_expiry` (`expires_at`, `status`),
  CONSTRAINT `fk_client_invite_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  CONSTRAINT `fk_client_invite_replaced` FOREIGN KEY (`replaced_invite_id`)
    REFERENCES `client_invite` (`invite_id`),
  CONSTRAINT `fk_client_invite_joined` FOREIGN KEY (`joined_client_user_id`)
    REFERENCES `client_user` (`client_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 7. blocked_email
--    A blocked address cannot be invited or sign in. unblocked_time rather
--    than a delete, so the history of who blocked whom survives an unblock.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `blocked_email` (
  `block_id`       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_id`      INT UNSIGNED NOT NULL,
  `email`          VARCHAR(180) NOT NULL,
  `reason`         VARCHAR(255) NULL,
  `blocked_by`     VARCHAR(40)  NOT NULL,
  `blocked_time`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `unblocked_by`   VARCHAR(40)  NULL,
  `unblocked_time` DATETIME(3)  NULL,
  PRIMARY KEY (`block_id`),
  KEY `ix_blocked_email_lookup` (`client_id`, `email`, `unblocked_time`),
  CONSTRAINT `fk_blocked_email_client` FOREIGN KEY (`client_id`)
    REFERENCES `client` (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 8. admin_scope
--    Which clients and teams a Sub Admin may administer.
--
--    One row per grant, holding EITHER a client id OR a team id, never both.
--    A client row means every team in that client, including teams created
--    later. A team row means that team alone.
--
--    An Admin needs no rows, because their scope is everything. A Sub Admin
--    with no rows administers NOTHING, not everything. That is the safe
--    direction and the isolation tests check it explicitly.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `admin_scope` (
  `scope_id`     INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `emp_id`       VARCHAR(20)  NOT NULL,
  `client_id`    INT UNSIGNED NULL,
  `team_id`      INT UNSIGNED NULL,
  `created_by`   VARCHAR(40)  NULL,
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `removed_by`   VARCHAR(40)  NULL,
  `removed_time` DATETIME(3)  NULL,
  `scope_key`    VARCHAR(40) GENERATED ALWAYS AS (
                   IF(`client_id` IS NOT NULL,
                      CONCAT('c:', `client_id`),
                      CONCAT('t:', `team_id`))
                 ) STORED,
  PRIMARY KEY (`scope_id`),
  UNIQUE KEY `uq_admin_scope` (`emp_id`, `scope_key`),
  KEY `ix_admin_scope_emp` (`emp_id`, `removed_time`),
  CONSTRAINT `fk_admin_scope_client` FOREIGN KEY (`client_id`)
    REFERENCES `client` (`client_id`),
  CONSTRAINT `fk_admin_scope_team` FOREIGN KEY (`team_id`)
    REFERENCES `team` (`team_id`),
  CONSTRAINT `ck_admin_scope_one_target` CHECK (
    (`client_id` IS NOT NULL AND `team_id` IS NULL) OR
    (`client_id` IS NULL     AND `team_id` IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 9. login_attempt
--    The lockout counter, for employees and client users alike.
--
--    Rows are created for UNKNOWN addresses too. That is deliberate: if an
--    unknown address were not counted, the lockout itself would tell an
--    attacker which addresses exist. Same counter, same lockout, same
--    message, whoever is on the other end.
--
--    identity is the lowercased email, or an emp_id for a staff sign-in.
--    No password, no OTP, no token is stored here. Ever.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `login_attempt` (
  `attempt_id`      BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `identity_type`   ENUM('employee','client_user','unknown') NOT NULL,
  `identity`        VARCHAR(190) NOT NULL,
  `failed_count`    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  `first_failed_at` DATETIME(3)  NULL,
  `last_failed_at`  DATETIME(3)  NULL,
  `locked_until`    DATETIME(3)  NULL,
  `created_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_time`    DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`attempt_id`),
  UNIQUE KEY `uq_login_attempt` (`identity_type`, `identity`),
  KEY `ix_login_attempt_locked` (`locked_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 10. setting
--     Global switches and per-client overrides in one table.
--
--     client_id is 0 for a global setting rather than NULL, because MySQL
--     allows many NULLs in a unique key and a NULL would let two rows claim
--     the same global key.
--
--     The three phase 1 settings are seeded at the bottom of this file.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `setting` (
  `setting_id`    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `client_id`     INT UNSIGNED NOT NULL DEFAULT 0,   -- 0 means global
  `setting_key`   VARCHAR(80)  NOT NULL,
  `setting_value` VARCHAR(500) NOT NULL,
  `created_by`    VARCHAR(40)  NULL,
  `created_time`  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_by`    VARCHAR(40)  NULL,
  `updated_time`  DATETIME(3)  NULL ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`setting_id`),
  UNIQUE KEY `uq_setting` (`client_id`, `setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 11. setup_history
--     The dAdmin-side trail: every setup change made from the dChat pages
--     inside dAdmin, with the acting admin's emp_id, as decided on
--     17 December.
--     APPEND ONLY. Triggers at the bottom of this file refuse UPDATE and
--     DELETE outright, so this is not a convention somebody can forget.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `setup_history` (
  `history_id`   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor_emp_id` VARCHAR(20)  NOT NULL,
  `action`       VARCHAR(80)  NOT NULL,
  `entity_type`  VARCHAR(40)  NOT NULL,
  `entity_id`    VARCHAR(64)  NULL,
  `client_id`    INT UNSIGNED NULL,
  `team_id`      INT UNSIGNED NULL,
  `summary`      VARCHAR(500) NOT NULL,
  `ip`           VARCHAR(45)  NULL,
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`history_id`),
  KEY `ix_setup_history_actor`  (`actor_emp_id`, `created_time`),
  KEY `ix_setup_history_client` (`client_id`, `created_time`),
  KEY `ix_setup_history_time`   (`created_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 12. audit_log
--     In-app admin actions: private chat review requests and openings,
--     exports, deletions, access changes.
--     KEPT FOREVER and APPEND ONLY, per Addendum 06 item 6. Triggers below
--     refuse UPDATE and DELETE.
--
--     detail holds identifiers and counts. It MUST NOT hold message text,
--     file names, file contents, OTPs, tokens, passwords or patient details.
--     Anything a reviewer needs beyond an identifier is looked up live.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `audit_log` (
  `audit_id`     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `actor_type`   ENUM('employee','client_user','system') NOT NULL,
  `actor_id`     VARCHAR(40)  NULL,
  `action`       VARCHAR(80)  NOT NULL,
  `entity_type`  VARCHAR(40)  NOT NULL,
  `entity_id`    VARCHAR(64)  NULL,
  `client_id`    INT UNSIGNED NULL,
  `team_id`      INT UNSIGNED NULL,
  `detail`       JSON         NULL,
  `ip`           VARCHAR(45)  NULL,
  `user_agent`   VARCHAR(255) NULL,
  `created_time` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`audit_id`),
  KEY `ix_audit_actor`  (`actor_type`, `actor_id`, `created_time`),
  KEY `ix_audit_entity` (`entity_type`, `entity_id`),
  KEY `ix_audit_team`   (`team_id`, `created_time`),
  KEY `ix_audit_time`   (`created_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
-- 13. mail_outbox
--     Every email dChat sends goes in here first and a worker delivers it, so
--     a SendGrid outage retries instead of losing an invite.
--
--     payload holds template variables: a first name, a team name, a link.
--     It MUST NOT hold message text, file names or patient details. SendGrid
--     is not covered for patient data. The only thing a notification email
--     ever says is that there is something to read, and where to read it.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `mail_outbox` (
  `mail_id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `to_email`        VARCHAR(180) NOT NULL,
  `reply_to_email`  VARCHAR(180) NULL,
  `template_key`    VARCHAR(60)  NOT NULL,
  `payload`         JSON         NULL,
  `status`          ENUM('queued','sending','sent','failed','cancelled') NOT NULL DEFAULT 'queued',
  `attempts`        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `next_attempt_at` DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `last_error`      VARCHAR(500) NULL,
  `sent_time`       DATETIME(3)  NULL,
  `created_by`      VARCHAR(40)  NULL,
  `created_time`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`mail_id`),
  KEY `ix_mail_outbox_queue` (`status`, `next_attempt_at`),
  KEY `ix_mail_outbox_to`    (`to_email`, `created_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ----------------------------------------------------------------------------
--  Append-only enforcement.
--
--  "Append only" written in a comment is a wish. These four triggers make it
--  a fact: MySQL itself refuses the statement, whoever runs it and whatever
--  the application code believes it is doing.
--
--  DROP then CREATE, because MySQL has no CREATE TRIGGER IF NOT EXISTS. This
--  is what keeps this file safe to run twice.
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `trg_setup_history_no_update`;
DROP TRIGGER IF EXISTS `trg_setup_history_no_delete`;
DROP TRIGGER IF EXISTS `trg_audit_log_no_update`;
DROP TRIGGER IF EXISTS `trg_audit_log_no_delete`;

DELIMITER $$

CREATE TRIGGER `trg_setup_history_no_update`
BEFORE UPDATE ON `setup_history` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'setup_history is append only. Rows cannot be changed.';
END$$

CREATE TRIGGER `trg_setup_history_no_delete`
BEFORE DELETE ON `setup_history` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'setup_history is append only. Rows cannot be deleted.';
END$$

CREATE TRIGGER `trg_audit_log_no_update`
BEFORE UPDATE ON `audit_log` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'audit_log is append only and kept forever. Rows cannot be changed.';
END$$

CREATE TRIGGER `trg_audit_log_no_delete`
BEFORE DELETE ON `audit_log` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000'
    SET MESSAGE_TEXT = 'audit_log is append only and kept forever. Rows cannot be deleted.';
END$$

DELIMITER ;


-- ----------------------------------------------------------------------------
--  Phase 1 settings, seeded with the values decided on 17 December.
--  Safe to run twice: an existing row is left alone, so a value you change in
--  the UI is not reset by a second run.
-- ----------------------------------------------------------------------------
INSERT INTO `setting` (`client_id`, `setting_key`, `setting_value`, `created_by`)
VALUES
  -- Addendum 06 item 7. "Ask first", never silent. The two people are told.
  (0, 'private_chat_review_mode',   'ask_first', 'SYSTEM'),
  -- Hours an urgent override stays open before it lapses.
  (0, 'private_chat_urgent_hours',  '2',         'SYSTEM'),
  -- Stays OFF until the server RAM upgrade. The dAdmin toggle is greyed out
  -- and says why, rather than being hidden.
  (0, 'virus_scan_enabled',         '0',         'SYSTEM'),
  -- Counts everyone in the room, employees and client users alike.
  (0, 'group_member_limit',         '12',        'SYSTEM'),
  -- Minutes before a revoked, blocked or deactivated session is cut.
  (0, 'session_recheck_seconds',    '60',        'SYSTEM')
ON DUPLICATE KEY UPDATE `setting_id` = `setting_id`;   -- no-op on a second run


-- ----------------------------------------------------------------------------
--  Grant the application user its own database. Run as root.
--  dChat owns dchat outright; the narrow grants are the ones on dadmin and
--  depr, in files 005 and 006.
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON `dchat`.* TO 'dchat_app'@'localhost';
FLUSH PRIVILEGES;


-- ----------------------------------------------------------------------------
--  Checks. Read all four answers.
-- ----------------------------------------------------------------------------

-- 1. Expect 13 tables.
SELECT COUNT(*) AS tables_created
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_TYPE` = 'BASE TABLE';

SELECT `TABLE_NAME`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_TYPE` = 'BASE TABLE'
ORDER BY `TABLE_NAME`;

-- 2. Expect 4 triggers.
SELECT COUNT(*) AS append_only_triggers
FROM `information_schema`.`TRIGGERS`
WHERE `TRIGGER_SCHEMA` = 'dchat';

-- 3. Expect 5 settings.
SELECT `setting_key`, `setting_value` FROM `setting` WHERE `client_id` = 0
ORDER BY `setting_key`;

-- 4. Expect every row to say utf8mb4_unicode_ci. Any other collation here
--    will fail the first time a dchat table is compared against an emp_id.
SELECT `TABLE_NAME`, `TABLE_COLLATION`
FROM `information_schema`.`TABLES`
WHERE `TABLE_SCHEMA` = 'dchat' AND `TABLE_COLLATION` <> 'utf8mb4_unicode_ci';
