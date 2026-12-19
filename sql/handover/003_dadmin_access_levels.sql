-- ============================================================================
--  dChat handover 003: the six access grid rows.
--
--  SAFE TO RUN TWICE: yes. access_levels has no unique key on
--  (category, page_name), so a plain INSERT would quietly duplicate every row
--  on a second run and the Access Level Configuration screen would show each
--  page twice. The anti-join below prevents that.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--
--  What this does:
--  Registers dChat's six dAdmin pages in the role grid, so the navbar can show
--  them and AccessGate can allow or refuse them.
--
--  display_order 70 up. NOT 60 as the plan first said: dAI already occupies
--  57 to 68, so 60 would have collided. Checked against the dump before
--  writing this file.
--
--  Why Sub Admin has four of the six:
--    Configure Clients    Sub Admin may open and edit the clients assigned to
--                         them. Creating a new client is refused on the
--                         server, and the row filter is dchat.admin_scope.
--    Teams and Mapping    Their assigned teams only, same filter.
--    Invites and Access   Their assigned teams only, same filter.
--    Settings             Admin only. These are suite-wide switches: private
--                         chat review mode, the virus scan toggle, and who is
--                         auto-added to every team. Not a per-client setting.
--    Setup History        Their own scope only, so they can see what they and
--                         others changed on their clients.
--    User Interface       Everybody. This is the gate for opening dChat
--                         itself, and the app is for employees and clients
--                         alike, not only admins.
--
--  The grid is a page-level gate only. It cannot express "this client but not
--  that one". Row-level scope is enforced on the server against
--  dchat.admin_scope, and the isolation tests in phase 1 step 10 prove it.
-- ============================================================================
USE `dadmin`;

-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER
--
--  003 needs the tables listed below to exist already. If one of them is
--  missing, the CALL below fails with a plain message naming it and nothing
--  after this point runs, so a half-built schema is not left behind.
--  access_levels is a dAdmin table and is always there, then run this file again.
--
--  The check leaves nothing behind: the procedure is dropped either way.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_003`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_003`()
BEGIN
    DECLARE missing TEXT;
    DECLARE msg VARCHAR(128);

    SELECT GROUP_CONCAT(want.n ORDER BY want.n SEPARATOR ', ') INTO missing
      FROM (
            SELECT 'access_levels' AS n
           ) AS want
     WHERE NOT EXISTS (
               SELECT 1
                 FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME   = want.n
           );

    IF missing IS NOT NULL THEN
        SET msg = CONCAT('003 is out of order. access_levels is a dAdmin table and is always there. Missing: ', missing);
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_003`();
DROP PROCEDURE `zz_handover_check_003`;

INSERT INTO `access_levels`
  (`category`, `page_name`, `admin_access`, `subadmin_access`,
   `manager_access`, `user_access`, `created_by`, `display_order`)
SELECT w.`category`, w.`page_name`, w.`adm`, w.`sub`, w.`mgr`, w.`usr`,
       'SYSTEM', w.`ord`
FROM (
  SELECT 'dChat' AS `category`, 'Configure Clients'  AS `page_name`, 1 AS `adm`, 1 AS `sub`, 0 AS `mgr`, 0 AS `usr`, 70 AS `ord`
  UNION ALL SELECT 'dChat', 'Teams and Mapping',  1, 1, 0, 0, 71
  UNION ALL SELECT 'dChat', 'Invites and Access', 1, 1, 0, 0, 72
  UNION ALL SELECT 'dChat', 'Settings',           1, 0, 0, 0, 73
  UNION ALL SELECT 'dChat', 'Setup History',      1, 1, 0, 0, 74
  UNION ALL SELECT 'dChat', 'User Interface',     1, 1, 1, 1, 75
) AS w
WHERE NOT EXISTS (
  SELECT 1 FROM `access_levels` a
  WHERE a.`category` = w.`category` AND a.`page_name` = w.`page_name`
);

SELECT ROW_COUNT() AS rows_added,
       'Expect 6 on a first run, 0 on a second.' AS note;

-- Check. Expect exactly six rows, orders 70 to 75, no duplicates.
SELECT `page_name`, `admin_access`, `subadmin_access`,
       `manager_access`, `user_access`, `display_order`
FROM `access_levels`
WHERE `category` = 'dChat'
ORDER BY `display_order`;

-- Check. Expect an empty result. Any row here means a duplicate crept in.
SELECT `page_name`, COUNT(*) AS copies
FROM `access_levels`
WHERE `category` = 'dChat'
GROUP BY `page_name`
HAVING COUNT(*) > 1;
