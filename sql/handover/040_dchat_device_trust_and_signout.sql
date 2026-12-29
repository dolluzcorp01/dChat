-- ----------------------------------------------------------------------------
--  040  A TRUSTED BROWSER IS ONE BROWSER, AND SIGNING OUT REALLY ENDS IT
--
--  RUN AGAINST: your LOCAL MySQL first. Never production without Shoban.
--
--  RUN AS: root, or any account that may CREATE TABLE in `dchat`. The
--  application account `dchat_app` holds SELECT, INSERT, UPDATE and DELETE
--  on `dchat`.* from 007, so both tables are covered the moment they exist
--  and this file grants nothing further.
--
--  DATABASE: dchat only. Nothing in dadmin or depr is touched, read or
--  written. That is the whole reason the first table is here rather than in
--  dadmin: see below.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS twice over, and not
--  one INSERT, UPDATE or DELETE in the file. SQL_SAFE_UPDATES is therefore
--  never touched: there is no write for it to guard.
--
--  NEEDS 007 FIRST, which is the database itself.
--
--  ---------------------------------------------------------------------
--  WHY: TABLE 1, `trusted_device`
--
--  "Trust this browser for 30 days" did not trust a browser. The row it
--  wrote lives in dadmin.login_2fa_trust and is keyed by the app and the
--  employee and nothing else, so ticking the box once switched the sign-in
--  code off for that person EVERYWHERE, in any browser, on any machine,
--  for the whole window. Somebody holding only the password walked in
--  without a code. Found in the security review of 29 December.
--
--  The fix needs a third part of the key: which browser. dadmin's table
--  cannot carry it, because its unique key is (app_key, emp_id) and every
--  other dApp writes to that table through the same key. Widening it would
--  mean dropping a unique key other apps depend on, which is exactly what
--  CLAUDE.md forbids: new columns and rows in dadmin, never a change to
--  what is already there.
--
--  So dChat keeps its own list, in its own database, and stops reading
--  dadmin's. Nothing in dadmin changes, and no other app is touched.
--
--  THE BROWSER IS NAMED BY A COOKIE IT CANNOT READ. On the sign-in that
--  grants the trust, the server writes 32 random bytes into an httpOnly
--  cookie of its own and stores only the SHA-256 of them here. The cookie
--  identifies the browser; the hash is all the database ever holds, so a
--  copy of this table is not a set of keys to anybody's sign-in.
--
--  EVERYBODY RE-TRUSTS ONCE. The old rows in dadmin are not read any more,
--  so the first dChat sign-in after this change emails a code even to
--  somebody who ticked the box last week. That is the point of the change
--  and it is a one-off.
--
--  ---------------------------------------------------------------------
--  WHY: TABLE 2, `staff_signout`
--
--  Signing out cleared the cookies and nothing else. The token inside them
--  stayed valid for its whole seven days, so a copy of it taken before the
--  press still worked, and a socket already open in another tab carried on
--  receiving messages. The session gate asks the directory three questions
--  on every request; this adds a fourth that dChat can answer itself:
--  has this person signed out since this token was issued.
--
--  WHY NOT dadmin.login_session_revoke, WHICH ALREADY MEANS THIS. Because
--  writing to it would need an INSERT grant on a dAdmin table that only
--  dAdmin writes today, and a sign-out is not an administrator's revoke:
--  it must not show up in dAdmin's revoke list as though somebody had been
--  cut off. dChat reads that table exactly as before, and now reads this
--  one as well, taking whichever stamp is later.
--
--  ONE ROW PER EMPLOYEE, overwritten. There is no history here and there
--  should not be: the only question ever asked of it is "what is the
--  latest moment this person signed out".
--
--  A CLIENT NEEDS NO TABLE. client_user.sessions_revoked_at already exists
--  and dChat already owns it, so a client's sign-out writes there.
-- ----------------------------------------------------------------------------

USE `dchat`;


-- ── 0. The guard: this file is 040 and it is not first ──────────────────
--
--  Run against an empty database it would make two tables that look right
--  and belong to nothing. It stops with a sentence saying what to run
--  instead rather than half building something.

DROP PROCEDURE IF EXISTS `zz_handover_check_040`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_040`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_user'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '040 is out of order. Run 007 first: this is not the dChat database.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_040`();
DROP PROCEDURE `zz_handover_check_040`;


-- ---------------------------------------------------------------------------
--  1. The trusted browsers.
--
--  THE TYPES ARE COPIED, not guessed. An employee id is VARCHAR(20)
--  everywhere in this suite, which is what dadmin.employee.emp_id is.
--
--  There is no foreign key to dadmin: it is a different database and a
--  different account's, and dChat may not constrain it. The employee is
--  checked against the directory on every sign-in anyway, which is a
--  stronger guarantee than a key would be.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `trusted_device` (
  `trust_id`       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,

  -- Same type as `dadmin`.`employee`.`emp_id`.
  `emp_id`         VARCHAR(20) NOT NULL,

  -- SHA-256, hex, of the value in the browser's own cookie. Never the
  -- value itself: this column is the thing a stolen backup would contain,
  -- and a hash of a random 32 bytes is of no use to anybody.
  `device_hash`    CHAR(64) NOT NULL,

  -- When the trust runs out. Compared with NOW() and nothing else.
  `trusted_until`  DATETIME NOT NULL,

  -- What the admin's setting said at the moment it was granted, kept so a
  -- shortened setting can be told apart from a short grant when somebody
  -- asks why they were sent a code.
  `granted_days`   SMALLINT UNSIGNED NOT NULL,

  `created_time`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- Touched on every sign-in this browser is let through without a code,
  -- so an old row can be told from one in daily use.
  `last_used_time` DATETIME(3) NULL,

  PRIMARY KEY (`trust_id`),

  -- ONE ROW PER PERSON PER BROWSER. Trusting the same browser again moves
  -- the date on the row that is there rather than adding a second.
  UNIQUE KEY `uq_trusted_device` (`emp_id`, `device_hash`),

  -- The sign-in read: this person, this browser, still in date.
  KEY `ix_trusted_device_until` (`emp_id`, `trusted_until`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  2. The sign-out stamp.
--
--  Compared against the issue time inside the token, in whole seconds as
--  the token carries it, exactly as dadmin.login_session_revoke already is.
--  DATETIME(3) for the same reason that table uses it: signing out at
--  10:00:00.9 must kill a token issued at 10:00:00, and a whole-second
--  column would leave that hole open for a second at a time.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `staff_signout` (
  -- Same type as `dadmin`.`employee`.`emp_id`. One row per person.
  `emp_id`   VARCHAR(20) NOT NULL,

  `cut_at`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`emp_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
--  3. Proof, to read on screen.
--
--  Both tables exist, both are empty on a first run, and the unique key
--  that makes a trust per browser rather than per person is there.
-- ---------------------------------------------------------------------------
SELECT TABLE_NAME, TABLE_ROWS, TABLE_COLLATION
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN ('trusted_device', 'staff_signout')
 ORDER BY TABLE_NAME;

SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'trusted_device'
 ORDER BY INDEX_NAME, SEQ_IN_INDEX;
