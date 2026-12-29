-- ============================================================================
--  dChat handover 029: ONE TABLE, for a message written now and sent later.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, and nothing here
--  writes to a row in any table. A second run adds nothing and destroys
--  nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may CREATE TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  on `dchat`.* from 007, so the new table is covered the moment it exists
--  and this file grants nothing further.
--
--  NEEDS 012 FIRST. Every row points at a conversation.
--
--  WHY IT EXISTS.
--
--  The Send button in a direct message carries a dropdown: Send now, Send
--  later, Assign as task. Send later asks for a date and a time and holds
--  the words until then.
--
--  A HELD MESSAGE IS NOT A MESSAGE. It is not in `message`, it has no id in
--  the conversation's sequence, and nobody but the person who wrote it can
--  see it or know it exists. Putting it in `message` with a flag would mean
--  every reader of every conversation query would have to remember to
--  exclude it, and the first one that forgot would show somebody a message
--  that had not been sent yet. So it lives in a table of its own and becomes
--  a real message only when the sweeper sends it.
--
--  THE MOMENT IS EPOCH MILLISECONDS, like a task's ETA and for the same
--  reason: `config/db.js` runs the pool at +05:30 and a DATETIME read back
--  through it is a wall clock with no zone on it. A number is the same
--  instant to everybody, and `send_zone` records the zone the sender was
--  sitting in when they picked it, so the screen can say "7:30 PM IST" to
--  the person who set it and the right local time to anybody else.
--
--  WHAT IT DOES NOT HOLD: files. A scheduled message is words only for now.
--  An attachment waits in `message_attachment` keyed to a message id, and a
--  file held for three days by a row that might be cancelled is a different
--  problem from this one.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard, and turning a guard
--  off around statements that do not need it is how a session ends up
--  unguarded.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_029`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_029`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'conversation'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '029 is out of order. Run 012 first: there is no `conversation` table to point at.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'message'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '029 is out of order. Run 012 first: there is no `message` table for a held message to become.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_029`();
DROP PROCEDURE `zz_handover_check_029`;


-- ---------------------------------------------------------------------------
--  1. The table.
--
--  THE TYPES ARE COPIED FROM 012, not guessed. A foreign key whose column
--  differs from the one it points at in type, width or signedness is refused
--  with error 3780 and the whole CREATE fails, which is exactly how handover
--  027 went wrong the first time it was run.
--
--      conversation.conversation_id   BIGINT UNSIGNED
--      message.message_id             BIGINT UNSIGNED
--      member keys (generated)        VARCHAR(40)
--      employee ids                   VARCHAR(20)
--      client_user.client_user_id     INT UNSIGNED
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `scheduled_message` (
  `scheduled_message_id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,

  -- Same type as `conversation`.`conversation_id`.
  `conversation_id`   BIGINT UNSIGNED NOT NULL,

  -- WHO WROTE IT. The same three columns and the same generated key as
  -- `message`, so the sweeper can copy them across without translating.
  -- There is no 'system' sender here: nothing schedules a message on
  -- somebody's behalf, and a held message with no author would be a message
  -- nobody could cancel.
  `sender_type`       ENUM('employee','client_user') NOT NULL,
  `sender_emp_id`     VARCHAR(20) NULL,
  `sender_client_user_id` INT UNSIGNED NULL,

  `body_text`         MEDIUMTEXT NOT NULL,

  -- WHEN. Epoch milliseconds, and the zone the sender picked it in. See the
  -- header: a DATETIME read back through this pool is a wall clock with no
  -- zone on it, and two people in two countries must not be shown different
  -- instants for the same held message.
  `send_at_ms`        BIGINT NOT NULL,
  `send_zone`         VARCHAR(64) NOT NULL,

  -- pending   waiting for its moment, visible to its sender only
  -- sent      the sweeper posted it; `message_id` says what it became
  -- cancelled the sender took it back before it went
  -- failed    its moment came and it could not go. `failed_reason` says why,
  --           and the one reason that matters is that the two people no
  --           longer share a live workspace: a message written in January
  --           must not arrive in March to somebody who has since been taken
  --           out of the team.
  `state`             ENUM('pending','sent','cancelled','failed') NOT NULL DEFAULT 'pending',
  `failed_reason`     VARCHAR(255) NULL,

  -- Same type as `message`.`message_id`. NULL until it has been sent.
  `message_id`        BIGINT UNSIGNED NULL,

  `created_time`      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `edited_time`       DATETIME(3) NULL,
  `cancelled_time`    DATETIME(3) NULL,
  `sent_time`         DATETIME(3) NULL,

  `sender_key`        VARCHAR(40) GENERATED ALWAYS AS (
                        CASE `sender_type`
                          WHEN 'employee' THEN CONCAT('e:', `sender_emp_id`)
                          ELSE CONCAT('c:', `sender_client_user_id`)
                        END
                      ) STORED,

  PRIMARY KEY (`scheduled_message_id`),

  -- The sweeper's own query: everything pending whose moment has passed.
  -- state first, because all but a handful of rows are not pending.
  KEY `ix_scheduled_due` (`state`, `send_at_ms`),
  -- One person's held messages in one conversation, which is what the
  -- composer draws above the box.
  KEY `ix_scheduled_mine` (`conversation_id`, `sender_key`, `state`),

  CONSTRAINT `fk_scheduled_conversation` FOREIGN KEY (`conversation_id`)
    REFERENCES `conversation` (`conversation_id`),
  CONSTRAINT `fk_scheduled_message` FOREIGN KEY (`message_id`)
    REFERENCES `message` (`message_id`),

  CONSTRAINT `ck_scheduled_sender` CHECK (
    (`sender_type` = 'employee'    AND `sender_emp_id` IS NOT NULL AND `sender_client_user_id` IS NULL) OR
    (`sender_type` = 'client_user' AND `sender_emp_id` IS NULL     AND `sender_client_user_id` IS NOT NULL)
  ),

  -- THE SAME FLOOR A TASK'S ETA HAS. A moment in seconds rather than
  -- milliseconds would be some time in 1970 and would send the instant the
  -- sweeper next woke up. 1000000000000 is 9 September 2001.
  CONSTRAINT `ck_scheduled_when` CHECK (`send_at_ms` > 1000000000000),

  -- A sent row must say what it became; a row that is not sent must not
  -- claim a message. Without this a failed send could leave a row pointing
  -- at somebody else's message id.
  CONSTRAINT `ck_scheduled_state` CHECK (
    (`state` = 'sent'      AND `message_id` IS NOT NULL AND `sent_time` IS NOT NULL) OR
    (`state` = 'cancelled' AND `message_id` IS NULL     AND `cancelled_time` IS NOT NULL) OR
    (`state` IN ('pending','failed') AND `message_id` IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  2. Proof.
--
--  The table must be there, with its two foreign keys and its three checks,
--  and it must be empty: nothing in this file wrote a row.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'scheduled_message')
        AS `table there, must be 1`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'scheduled_message'
        AND CONSTRAINT_TYPE = 'FOREIGN KEY')
        AS `foreign keys, must be 2`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'scheduled_message'
        AND CONSTRAINT_TYPE = 'CHECK')
        AS `checks, must be 4`,
    (SELECT COUNT(*) FROM `scheduled_message`)
        AS `held messages, must be 0 on a first run`;
