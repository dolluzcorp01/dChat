-- ============================================================================
--  dChat handover 006: read-only grants on depr for the dChat database user.
--
--  SAFE TO RUN TWICE: yes. Re-granting a grant already held is not an error.
--
--  RUN AGAINST: your LOCAL copy of depr. Never production.
--  You need an account that can GRANT, so root. Run 005 first, because that
--  is where the dchat_app user is created.
--
--  NO SCHEMA CHANGE IN THIS FILE. Not one CREATE, ALTER, INSERT, UPDATE or
--  DELETE. dEpr is read only for dChat, now and later, and the four SELECT
--  grants below are the whole of dChat's relationship with that database.
--
--  Why these four tables and nothing else:
--    clients          the client company behind a dChat client record
--    client_domains   the allowed email domain, so an invite to an address
--                     outside the client's own domain can be refused
--    stakeholders     the client-side people a dChat client user maps to
--    client_contacts  names and roles for the people directory
--
--  Everything else in depr stays unreachable: reviews, scores, review text,
--  admin_users, stakeholder_otps, email logs, employee salary and allocation
--  data. dChat has no business with any of it, and MySQL will refuse it
--  rather than relying on dChat's code to stay polite.
--
--  Note on depr.admin_users in particular. It holds dEpr's own password
--  hashes. It is NOT granted, and it must not be. dEpr sessions cannot be
--  carried into dChat anyway, which is finding 1.2 in the plan.
-- ============================================================================
USE `depr`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  006 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  These are dEpr tables and are always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_006`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_006`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'clients' AS n
      UNION SELECT 'client_contacts'
      UNION SELECT 'client_domains'
      UNION SELECT 'stakeholders'
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('006 is out of order. These are dEpr tables and are always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_006`();
DROP PROCEDURE `zz_handover_check_006`;

GRANT SELECT ON `depr`.`clients`         TO 'dchat_app'@'localhost';
GRANT SELECT ON `depr`.`client_domains`  TO 'dchat_app'@'localhost';
GRANT SELECT ON `depr`.`stakeholders`    TO 'dchat_app'@'localhost';
GRANT SELECT ON `depr`.`client_contacts` TO 'dchat_app'@'localhost';

FLUSH PRIVILEGES;

-- Check. Every depr line below must say SELECT and nothing else, and must
-- name one of those four tables. There must be no line for depr.* as a whole.
SHOW GRANTS FOR 'dchat_app'@'localhost';
