-- ============================================================================
--  dChat handover 033: AN INVITE BELONGS TO A CLIENT. A TEAM IS OPTIONAL.
--
--  SAFE TO RUN TWICE: yes. Every step asks whether it has already been done.
--  The one UPDATE only fills rows that are still empty, so a second run
--  touches nothing.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  RUN AS: root, or any account that may ALTER TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  from 007, so the new column is covered the moment it exists and this
--  file grants nothing further.
--
--  NEEDS 007 FIRST. It changes `client_invite`, which 007 creates.
--
--  WHY IT EXISTS.
--
--  Sir's dAdmin page 1 puts "+ Add user" on the client panel, next to the
--  client's own user list, and says nothing about a team. Page 2 is where
--  teams happen, and its "Add client user" picks from that client's users -
--  people who already exist. So the order on the screens is: invite to the
--  CLIENT first, put them in a team later, or never.
--
--  The table was built the other way round. `team_id` was NOT NULL, so
--  every invite had to name a team, and Configure Clients had to grow a
--  team dropdown that is on neither screen. Worse, a client created this
--  morning has no team yet, so its "+ Add user" button could do nothing at
--  all until somebody went to another page.
--
--  So: `client_id` is added and `team_id` becomes optional. An invite now
--  says who it is for. Where they land, if anywhere, is a separate decision
--  on a separate screen.
--
--  NOTHING IS LOST. Every invite that exists was made against a team, and
--  that team belongs to a client, so the backfill below is exact rather
--  than a guess: it reads the client from the team the invite already
--  names. Old invites keep their team_id as well, so an invite that was to
--  a team still is one.
--
--  A CLIENT USER WITH NO TEAM CAN STILL SIGN IN. That was already true:
--  nothing in the sign-in gate asks for a team, and dChat already shows
--  "You are not in a team yet" where the chat list would be. This file does
--  not change it, and the line above is here so nobody reads the nullable
--  team_id as the thing that made it possible.
--
--  THE UPDATE AND THE GUARD. There is exactly one UPDATE in this file, in
--  step 2. SQL_SAFE_UPDATES is saved on the line before it and put back on
--  the line after, and nowhere else: the checks and the ALTERs above run
--  with the guard exactly as the person running this had it.
-- ============================================================================

USE `dchat`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind,
--  and it runs before anything touches SQL_SAFE_UPDATES: a file that turned
--  the guard off and then failed a check would leave the session unguarded
--  without saying so.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_033`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_033`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_invite'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '033 is out of order. Run 007 first: there is no `client_invite` table to change.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '033 is out of order. Run 007 first: there is no `client` table to point at.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_033`();
DROP PROCEDURE `zz_handover_check_033`;


-- ---------------------------------------------------------------------------
--  Before. How many invites there are, and how many already say which
--  client they are for. On a first run the second number is 0.
-- ---------------------------------------------------------------------------
SELECT COUNT(*) AS `invites before` FROM `client_invite`;


-- ---------------------------------------------------------------------------
--  1. The column, and the index to read it by.
--
--  Added NULL, because it cannot be filled until it exists. Step 3 makes it
--  NOT NULL once every row has a value.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_033_add_client`;
DELIMITER $$
CREATE PROCEDURE `zz_033_add_client`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'client_invite'
           AND COLUMN_NAME  = 'client_id'
    ) THEN
        ALTER TABLE `client_invite`
            ADD COLUMN `client_id` INT UNSIGNED NULL
                COMMENT 'Who the invite is for. An invite belongs to a client; a team is optional and may be decided later on Teams and Mapping.'
                AFTER `invite_id`;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'client_invite'
           AND INDEX_NAME   = 'ix_client_invite_client'
    ) THEN
        ALTER TABLE `client_invite`
            ADD KEY `ix_client_invite_client` (`client_id`, `status`);
    END IF;
END$$
DELIMITER ;
CALL `zz_033_add_client`();
DROP PROCEDURE `zz_033_add_client`;


-- ---------------------------------------------------------------------------
--  2. The backfill. Read from the team the invite already names, so it is
--  exact and not a guess.
--
--  Only rows that are still empty, which is what makes a second run a no-op
--  rather than a rewrite.
-- ---------------------------------------------------------------------------
SET @zz_033_safe = @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;
UPDATE `client_invite` ci
  JOIN `team` t ON t.`team_id` = ci.`team_id`
   SET ci.`client_id` = t.`client_id`
 WHERE ci.`client_id` IS NULL;
SET SQL_SAFE_UPDATES = @zz_033_safe;

SELECT COUNT(*) AS `invites still without a client, must be 0`
  FROM `client_invite`
 WHERE `client_id` IS NULL;


-- ---------------------------------------------------------------------------
--  3. The column becomes required, the foreign key goes on, and team_id
--  becomes optional.
--
--  In that order. Making team_id optional first would let a row in with
--  neither, for the seconds between the two statements.
--
--  The NOT NULL step is skipped if any row is still empty, which can only
--  happen if an invite names a team that no longer exists. That would be a
--  broken row rather than something this file should force, so it says so
--  below instead of failing with a type error nobody can read.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_033_tighten`;
DELIMITER $$
CREATE PROCEDURE `zz_033_tighten`()
BEGIN
    DECLARE orphans INT DEFAULT 0;

    SELECT COUNT(*) INTO orphans FROM `client_invite` WHERE `client_id` IS NULL;
    IF orphans > 0 THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '033 stopped: an invite names a team that is not in the team table. Fix that row, then run 033 again.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'client_invite'
           AND COLUMN_NAME  = 'client_id'
           AND IS_NULLABLE  = 'YES'
    ) THEN
        ALTER TABLE `client_invite`
            MODIFY COLUMN `client_id` INT UNSIGNED NOT NULL
                COMMENT 'Who the invite is for. An invite belongs to a client; a team is optional and may be decided later on Teams and Mapping.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA    = DATABASE()
           AND TABLE_NAME      = 'client_invite'
           AND CONSTRAINT_NAME = 'fk_client_invite_client'
    ) THEN
        ALTER TABLE `client_invite`
            ADD CONSTRAINT `fk_client_invite_client` FOREIGN KEY (`client_id`)
                REFERENCES `client` (`client_id`);
    END IF;

    -- And now the team may be absent. The foreign key on it stays: when
    -- there IS a team it must be a real one.
    IF EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'client_invite'
           AND COLUMN_NAME  = 'team_id'
           AND IS_NULLABLE  = 'NO'
    ) THEN
        ALTER TABLE `client_invite`
            MODIFY COLUMN `team_id` INT UNSIGNED NULL
                COMMENT 'The team this invite also puts them in, when the person inviting chose one. NULL means the invite is to the client only.';
    END IF;
END$$
DELIMITER ;
CALL `zz_033_tighten`();
DROP PROCEDURE `zz_033_tighten`;


-- ---------------------------------------------------------------------------
--  4. Proof.
--
--  client_id present and required, team_id present and optional, the key in
--  place, the foreign key in place, and every invite still carrying the
--  client it always implied.
-- ---------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'client_invite'
        AND COLUMN_NAME  = 'client_id'
        AND IS_NULLABLE  = 'NO')
        AS `client_id there and required, must be 1`,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'client_invite'
        AND COLUMN_NAME  = 'team_id'
        AND IS_NULLABLE  = 'YES')
        AS `team_id there and optional, must be 1`,
    (SELECT COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'client_invite'
        AND INDEX_NAME   = 'ix_client_invite_client')
        AS `index there, must be 1`,
    (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA    = DATABASE()
        AND TABLE_NAME      = 'client_invite'
        AND CONSTRAINT_NAME = 'fk_client_invite_client')
        AS `foreign key there, must be 1`,
    (SELECT COUNT(*) FROM `client_invite` WHERE `client_id` IS NULL)
        AS `invites without a client, must be 0`;

-- Check. Every invite that has a team must have the client that team
-- belongs to. Expect an empty result: a row here is a mismatch.
SELECT ci.`invite_id`, ci.`client_id` AS `invite says`, t.`client_id` AS `team says`
  FROM `client_invite` ci
  JOIN `team` t ON t.`team_id` = ci.`team_id`
 WHERE ci.`client_id` <> t.`client_id`;
