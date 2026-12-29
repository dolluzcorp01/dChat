-- ----------------------------------------------------------------------------
--  041  SIGN OUT ENDS THIS BROWSER. SIGN OUT OF ALL DEVICES ENDS THE REST.
--
--  RUN AGAINST: your LOCAL MySQL first. Never production without Shoban.
--
--  RUN AS: root, or any account that may CREATE TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  on `dchat`.* from 007, so the table is covered the moment it exists and
--  this file grants nothing further.
--
--  DATABASE: dchat only. Nothing in dadmin or depr is touched.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, and not one INSERT,
--  UPDATE or DELETE in the file, so SQL_SAFE_UPDATES is never touched.
--
--  NEEDS 040 FIRST, which is where signing out started meaning something.
--
--  ---------------------------------------------------------------------
--  WHY
--
--  040 made Sign out real: it wrote a moment, and the gate refused every
--  token issued before it. That was right about the token and too wide
--  about the person. Signing out of dChat on a borrowed laptop also
--  signed you out on your own desk, because one stamp per person cannot
--  tell two of their browsers apart.
--
--  So a session is given a NAME of its own when it is handed out: 24
--  random bytes, inside the token, carried by nothing else. Signing out
--  writes that one name here, and the gate refuses that one session. The
--  browser next to it carries a different name and is untouched.
--
--  "Sign out of all devices", the new button beside Forget trusted
--  browsers, is what Sign out used to do: it writes the person-wide stamp
--  that 040 added, and every session of theirs goes at once. Both still
--  exist because they answer two different worries, and the quiet one is
--  the one people press twenty times a day.
--
--  WHAT IS STORED, AND WHAT IS NOT. The name of a session that has ENDED,
--  and nothing else: no token, no cookie, no address, no browser string.
--  A row here cannot sign anybody in, and a copy of this table says only
--  that somebody pressed a button at a time.
--
--  WHY A LIST OF ENDED SESSIONS AND NOT A LIST OF LIVE ONES. A list of
--  live sessions would have to be written on every sign-in and kept in
--  step for ever, and a row lost would sign somebody out by accident. The
--  ended list is written once, read by one indexed lookup, and a row lost
--  is at worst a session that lives out its remaining days.
--
--  THE ROWS CLEAN THEMSELVES UP. `expires_at` is the moment the token
--  would have run out on its own, after which the row proves nothing. The
--  app deletes rows past that as it goes, a few hundred at a time.
--
--  TODAY'S SESSIONS ARE NOT AFFECTED. A token handed out before this
--  change carries no name, so Sign out clears its cookies, as it always
--  did, and "Sign out of all devices" still ends it outright. The first
--  sign-in after the change gets a name and the quiet button becomes
--  exact. Nobody is thrown out by running this file.
-- ----------------------------------------------------------------------------

USE `dchat`;


-- ── 0. The guard: this file is 041 and 040 comes first ──────────────────

DROP PROCEDURE IF EXISTS `zz_handover_check_041`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_041`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_user'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '041 is out of order. Run 007 first: this is not the dChat database.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_signout'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '041 is out of order. Run 040 first: there is no `staff_signout` table, which is what "Sign out of all devices" writes.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_041`();
DROP PROCEDURE `zz_handover_check_041`;


-- ---------------------------------------------------------------------------
--  1. The sessions that have ended.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `session_revoked` (
  -- The session's own name, as the token carries it: 24 random bytes in
  -- base64url, which is 32 characters. CHAR, because every one is the
  -- same length and this column is nothing but a key to look up.
  `sid`         CHAR(32) NOT NULL,

  -- Whose it was, as the 'e:' or 'c:' key every other table uses. Kept so
  -- the rows of one person can be read or cleared together, and so a row
  -- can be understood without the token it came from.
  `member_key`  VARCHAR(40) NOT NULL,

  `revoked_at`  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  -- When the token behind it would have expired anyway. Past this the row
  -- proves nothing and is deleted.
  `expires_at`  DATETIME NOT NULL,

  PRIMARY KEY (`sid`),

  -- The sweep: everything past its time, oldest first.
  KEY `ix_session_revoked_expiry` (`expires_at`),

  -- Reading one person's ended sessions.
  KEY `ix_session_revoked_member` (`member_key`, `revoked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  2. Proof, to read on screen. The table exists, it is empty on a first
--     run, and its primary key is the session name.
-- ---------------------------------------------------------------------------
SELECT TABLE_NAME, TABLE_ROWS, TABLE_COLLATION
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'session_revoked';

SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'session_revoked'
 ORDER BY INDEX_NAME, SEQ_IN_INDEX;
