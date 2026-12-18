-- ============================================================================
--  dChat handover 014: when each person was last connected.
--
--  SAFE TO RUN TWICE: yes. CREATE TABLE IF NOT EXISTS, nothing else.
--
--  RUN AGAINST: your LOCAL MySQL. Never production.
--
--  WHY THIS EXISTS. A one to one chat header says "Online" or "Last seen
--  14:32", the way every chat app does. Online is a live socket and needs no
--  table. Last seen does: it is the one fact about somebody that is true
--  precisely when they are NOT connected, so there is nothing in memory to
--  read it from, and a server restart would otherwise wipe it.
--
--  WHAT IS IN HERE AND WHAT IS NOT. One member key and one timestamp. No
--  session lengths, no history, no count of how long anybody was online, and
--  only the LATEST time: each connect and disconnect overwrites the row
--  rather than adding to it. There is deliberately nothing in this table to
--  build a working-hours report out of, because the F1 screens say online
--  hours and reports are admin-only and this is not that.
--
--  WHO IS EVER SHOWN IT. Only the other person in a one to one chat, who is
--  already in a team with them. It is not in the chat list, not in the
--  member list of a group and not in any route a client can call for
--  somebody they do not share a DM with.
--
--  NO NEW GRANT NEEDED. Handover 007 already grants dchat_app
--  SELECT, INSERT, UPDATE, DELETE on `dchat`.*, which covers a new table.
-- ============================================================================

USE `dchat`;

CREATE TABLE IF NOT EXISTS `person_presence` (
  `member_key`     VARCHAR(40) NOT NULL,
  `last_seen_time` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                               ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`member_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Expect 27 tables in `dchat` after this file: the 26 handover 013 left,
-- plus person_presence.
SELECT COUNT(*) AS tables_in_dchat
  FROM information_schema.tables
 WHERE table_schema = 'dchat';

SELECT member_key, last_seen_time
  FROM `person_presence`
 ORDER BY last_seen_time DESC;
