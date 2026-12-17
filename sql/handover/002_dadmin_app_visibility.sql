-- ============================================================================
--  dChat handover 002: the app visibility row.
--
--  SAFE TO RUN TWICE: yes. Keyed on app_name, so a second run leaves the row
--  exactly as it is rather than resetting a mode you changed by hand.
--
--  RUN AGAINST: your LOCAL copy of dadmin. Never production.
--
--  What this does:
--  Adds dChat to the table Inside D reads for the app kill switch and the
--  maintenance banner. Without the row, dChat is invisible to the suite.
--
--  mode 'employees', not 'visitors'. dChat is invite-only and carries client
--  conversations, so it must never show on the public tile wall. Compare
--  dSlip and dTime, which are 'visitors'.
-- ============================================================================
USE `dadmin`;

INSERT INTO `app_visibility` (`app_name`, `mode`, `updated_by`, `maintenance`)
VALUES ('dChat', 'employees', 'SYSTEM', 0)
ON DUPLICATE KEY UPDATE `app_name` = `app_name`;   -- no-op on a second run

-- Check. Expect one row: dChat, employees, maintenance 0.
SELECT `app_name`, `mode`, `maintenance`, `updated_by`, `updated_time`
FROM `app_visibility`
WHERE `app_name` = 'dChat';
