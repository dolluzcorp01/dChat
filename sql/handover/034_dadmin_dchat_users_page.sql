-- ============================================================================
--  dChat handover 034: ONE ACCESS ROW, for the new "dChat Users" page.
--
--  SAFE TO RUN TWICE: yes. The row is inserted only if it is not already
--  there. A second run adds nothing and changes nothing.
--
--  RUN AGAINST: your LOCAL MySQL, the `dadmin` database. Never production.
--
--  RUN AS: root, or any account that may INSERT into `dadmin.access_levels`.
--
--  NEEDS 003 FIRST. 003 put the six dChat rows in; this is the seventh.
--
--  NO UPDATE AND NO DELETE IN THIS FILE, which is why SQL_SAFE_UPDATES is
--  never touched: there is nothing here for it to guard.
--
--  WHY IT EXISTS.
--
--  Every page in dAdmin's navbar needs a row here or the navbar hides it,
--  and the route behind it refuses. "dChat Users" is a new page under the
--  dChat group: one list of everybody who can open dChat, Dolluz employees
--  and client users together, with who they are, which client they belong
--  to, which teams they are in and when they were last seen.
--
--  ADMIN ONLY, and that is the whole point of it. The five pages before it
--  are each about one client or one team, and a Sub Admin is granted the
--  ones they look after. This page is the opposite: it crosses every
--  client at once, so a Sub Admin seeing it would see people from clients
--  nobody gave them. It sits with Settings, the other admin-only row.
--
--  Pavithran asked for this page. It is not on sir's screens, and the note
--  in PLAN.md says so. F2 page 5, "Members and alignment", is the layout it
--  is drawn from.
-- ============================================================================

USE `dadmin`;


-- ---------------------------------------------------------------------------
--  STOP IF THIS FILE IS OUT OF ORDER.
--
--  The procedure is dropped either way, so the check leaves nothing behind.
-- ---------------------------------------------------------------------------
DROP PROCEDURE IF EXISTS `zz_handover_check_034`;
DELIMITER $$
CREATE PROCEDURE `zz_handover_check_034`()
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'access_levels'
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '034 is in the wrong database. access_levels is a dAdmin table: run this against `dadmin`.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM `access_levels`
         WHERE `category` = 'dChat' COLLATE utf8mb4_unicode_ci
    ) THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = '034 is out of order. Run 003 first: the dChat group has no rows yet.';
    END IF;
END$$
DELIMITER ;
CALL `zz_handover_check_034`();
DROP PROCEDURE `zz_handover_check_034`;


-- ---------------------------------------------------------------------------
--  The row. Order 76, so it follows the six from 003.
--
--  Admin 1, everybody else 0. Settings, the other admin-only page, is the
--  row it matches.
-- ---------------------------------------------------------------------------
INSERT INTO `access_levels`
  (`category`, `page_name`, `admin_access`, `subadmin_access`,
   `manager_access`, `user_access`, `created_by`, `display_order`)
SELECT w.`category`, w.`page_name`, w.`adm`, w.`sub`, w.`mgr`, w.`usr`,
       'SYSTEM', w.`ord`
FROM (
  SELECT 'dChat' AS `category`, 'dChat Users' AS `page_name`,
         1 AS `adm`, 0 AS `sub`, 0 AS `mgr`, 0 AS `usr`, 76 AS `ord`
) AS w
WHERE NOT EXISTS (
  SELECT 1 FROM `access_levels` a
  WHERE a.`category`  = w.`category`  COLLATE utf8mb4_unicode_ci
    AND a.`page_name` = w.`page_name` COLLATE utf8mb4_unicode_ci
);

SELECT ROW_COUNT() AS `rows added`,
       'Expect 1 on a first run, 0 on a second.' AS `note`;


-- ---------------------------------------------------------------------------
--  Proof. Seven dChat rows, orders 70 to 76, and no duplicates.
-- ---------------------------------------------------------------------------
SELECT `page_name`, `admin_access`, `subadmin_access`,
       `manager_access`, `user_access`, `display_order`
FROM `access_levels`
WHERE `category` = 'dChat' COLLATE utf8mb4_unicode_ci
ORDER BY `display_order`;

-- Check. Expect an empty result. Any row here means a duplicate crept in.
SELECT `page_name`, COUNT(*) AS `copies`
FROM `access_levels`
WHERE `category` = 'dChat' COLLATE utf8mb4_unicode_ci
GROUP BY `page_name`
HAVING COUNT(*) > 1;
