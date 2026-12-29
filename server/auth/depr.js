// ============================================================================
//  server/auth/depr.js
//
//  THE ONLY FILE IN dChat THAT MAY TOUCH THE depr DATABASE, AND IT ONLY READS.
//
//  CLAUDE.md: "All coupling to dEpr lives in server/auth/depr.js" and "Never
//  write to the dEpr database. Read only." dEpr is somebody else's app with
//  its own screens, its own history and its own users. A stray UPDATE from
//  dChat would be a bug nobody would look for in this repository.
//
//  READ ONLY IS ENFORCED THREE TIMES OVER:
//    1. MySQL. sql/handover/006 grants the dchat_app user SELECT, and only
//       SELECT, on exactly four depr tables. An INSERT is refused by the
//       server. Nothing else in depr is reachable at all: not the reviews,
//       not the scores, not the review text, not depr.admin_users with its
//       password hashes, not the stakeholder codes, not the email logs, not
//       the salary or allocation data.
//    2. readOnly() below, which refuses to hand anything but a SELECT to the
//       driver. It is a belt on top of MySQL's braces, and it catches the
//       mistake in this repository rather than in a grant somebody may have
//       widened on a different machine.
//    3. This module exports no function that writes. There is nothing to call.
//
//  WHY FOUR TABLES.
//    clients          the client company a dChat client record points at
//    client_domains   its real email domains, so an invite to an address
//                     outside them can be questioned
//    stakeholders     the client-side people a dChat client user maps to
//    client_contacts  names and roles for the people directory
//
//  AND WHY dChat HAS ITS OWN COPIES ANYWAY. dchat.client and
//  dchat.client_user exist next to these, which looks like duplication and is
//  not. A dChat client user needs a password hash, a status and a
//  sessions_revoked_at column, and dEpr has nowhere to put any of them, and
//  dChat may not add one. So dEpr stays the record of who the company is, and
//  dchat keeps the record of who may sign in. depr_client_id and
//  depr_stakeholder_id are the link, and both are nullable: a client can exist
//  in dChat before anybody adds it to dEpr, and dChat must never create one.
// ============================================================================

const getDBConnection = require("../../config/db");

// Fetched per query, not on require. See the note in dadmin.js.
const db = () => getDBConnection("depr");

// ── The guard ────────────────────────────────────────────────────────────
// Every statement in this file goes through here. A statement that is not a
// plain SELECT throws before it reaches the driver, and the throw names no
// client, no person and no value.
//
// Leading comments and whitespace are stripped first, so a statement cannot
// be disguised as a SELECT by putting one in front of it.
const WRITE_WORDS =
    /\b(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER|CREATE|GRANT|REVOKE|LOAD|RENAME|CALL|SET|LOCK|HANDLER)\b/i;

// Declared async on purpose: a statement that fails the guard then comes back
// as a rejected promise, exactly like a statement the database refuses. A
// caller writing `await depr.readOnly(...)` inside a try block catches both
// without having to know which kind of refusal it was.
async function readOnly(sql, params = []) {
    const bare = String(sql)
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/--[^\n]*/g, " ")
        .trim();

    if (!/^SELECT\b/i.test(bare)) {
        throw new Error("depr is read only: only SELECT may be sent to it");
    }
    if (WRITE_WORDS.test(bare)) {
        throw new Error("depr is read only: that statement contains a write keyword");
    }
    if (bare.includes(";")) {
        // The pool has multipleStatements off, so this cannot work anyway.
        // Refused here too, because the clearest error is the earliest one.
        throw new Error("depr is read only: one statement per call");
    }
    return new Promise((resolve, reject) =>
        db().query(bare, params, (e, r) => (e ? reject(e) : resolve(r)))
    );
}

// ── Client companies ─────────────────────────────────────────────────────
// Soft deleted rows are excluded everywhere. dEpr marks them with deleted_at
// rather than removing them, and a deleted client must not appear in a picker
// or quietly keep a dChat team alive.

const CLIENT_FIELDS = `
    c.id        AS depr_client_id,
    c.code      AS code,
    c.name      AS name,
    c.status    AS status,
    c.primary_domain AS primary_domain,
    c.color_hex AS color_hex`;

// The picker on dAdmin's Configure Clients page: "which dEpr company is this".
// Both the search text and the row cap are parameters. There is no string
// interpolation of a value anywhere in this file, including the LIMIT: an
// empty search becomes "%%", which matches every row because name and code
// are both NOT NULL in dEpr, so no second statement is needed for it.
async function listClients({ search = "", limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    const like = `%${String(search).trim()}%`;
    const rows = await readOnly(
        `SELECT ${CLIENT_FIELDS}
           FROM clients c
          WHERE c.deleted_at IS NULL
            AND (c.name LIKE ? OR c.code LIKE ?)
          ORDER BY c.name
          LIMIT ?`,
        [like, like, cap]
    );
    return rows;
}

async function getClient(deprClientId) {
    if (typeof deprClientId !== "string" || !deprClientId) return null;
    const rows = await readOnly(
        `SELECT ${CLIENT_FIELDS}
           FROM clients c
          WHERE c.id = ? AND c.deleted_at IS NULL
          LIMIT 1`,
        [deprClientId]
    );
    return rows[0] || null;
}

// ── Domains ──────────────────────────────────────────────────────────────
// What dEpr believes the company's email domains to be. dChat keeps its own
// list in dchat.client_domain, because an invite must be checked against
// something dChat controls and can correct. This read exists so the dAdmin
// screen can offer dEpr's answer as a suggestion when a client is linked.
async function domainsForClient(deprClientId) {
    if (typeof deprClientId !== "string" || !deprClientId) return [];
    const rows = await readOnly(
        `SELECT d.domain
           FROM client_domains d
          WHERE d.client_id = ?
          ORDER BY d.domain`,
        [deprClientId]
    );
    return rows.map((r) => r.domain);
}

// The same picker, but with each company's domains already attached.
//
// WHY THIS EXISTS RATHER THAN CALLING domainsForClient IN A LOOP. The dAdmin
// picker shows every dEpr company at once with its domains underneath. One
// query per company would be fifty round trips to build one dropdown, and
// they would all be to a database dChat is a guest in.
//
// GROUP_CONCAT has a length cap (group_concat_max_len, 1024 by default) and
// silently truncates past it. A company with that many domains does not
// exist, but a truncated list here would quietly drop a real domain and
// nobody would see it, so the count comes back separately and the caller can
// tell. Domains are ordered so the answer is stable between reads.
async function listClientsWithDomains({ search = "", limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    const like = `%${String(search).trim()}%`;
    const rows = await readOnly(
        `SELECT ${CLIENT_FIELDS},
                GROUP_CONCAT(d.domain ORDER BY d.domain SEPARATOR ',') AS domain_list,
                COUNT(d.domain) AS domain_count
           FROM clients c
           LEFT JOIN client_domains d ON d.client_id = c.id
          WHERE c.deleted_at IS NULL
            AND (c.name LIKE ? OR c.code LIKE ?)
          GROUP BY c.id, c.code, c.name, c.status, c.primary_domain, c.color_hex
          ORDER BY c.name
          LIMIT ?`,
        [like, like, cap]
    );

    return rows.map((r) => {
        const domains = r.domain_list ? String(r.domain_list).split(",") : [];
        return {
            depr_client_id: r.depr_client_id,
            code: r.code,
            name: r.name,
            status: r.status,
            primary_domain: r.primary_domain || null,
            domains,
            // True if GROUP_CONCAT cut the list short. The screen says so
            // rather than showing a shorter list as though it were complete.
            domains_truncated: Number(r.domain_count) > domains.length,
        };
    });
}

// ── Client-side people ───────────────────────────────────────────────────
// Who dEpr knows at that company. The Invites screen reads this so an admin
// can invite a stakeholder dEpr already has, instead of retyping a name and
// an address and getting one of them wrong.
//
// Inactive stakeholders are left out. Somebody dEpr has switched off must not
// be offered an invite to a private chat about their former employer's work.
async function listStakeholders(deprClientId) {
    if (typeof deprClientId !== "string" || !deprClientId) return [];
    // EVERY DEPARTMENT, not only the company-level people. A stakeholder is
    // either level 'client' or level 'dept', and the dAdmin picker shows
    // both: "every stakeholder in every department" is how Pavithran put
    // it. There is no join to client_departments for the department's NAME,
    // deliberately: handover 006 grants dChat four tables in dEpr and that
    // is not one of them. A name worth a new grant on somebody else's
    // database is not worth it for a line of small print in a dropdown.
    const rows = await readOnly(
        `SELECT s.id          AS depr_stakeholder_id,
                s.client_id   AS depr_client_id,
                s.first_name  AS first_name,
                s.last_name   AS last_name,
                s.email       AS email,
                s.designation AS designation,
                s.level       AS level
           FROM stakeholders s
          WHERE s.client_id = ? AND s.active = 1
          ORDER BY s.first_name, s.last_name`,
        [deprClientId]
    );
    return rows;
}

// The company's primary contact, which dEpr keeps on the client row itself
// rather than in the stakeholder table. Without this the one person most
// likely to be invited first was the one person the picker did not offer.
async function primaryContact(deprClientId) {
    if (typeof deprClientId !== "string" || !deprClientId) return null;
    const rows = await readOnly(
        `SELECT c.pc_first_name  AS first_name,
                c.pc_last_name   AS last_name,
                c.pc_email       AS email,
                c.pc_designation AS designation,
                c.pc_department  AS department
           FROM clients c
          WHERE c.id = ? AND c.deleted_at IS NULL
          LIMIT 1`,
        [deprClientId]
    );
    const row = rows[0];
    if (!row || !row.email) return null;
    return row;
}

async function getStakeholder(stakeholderId) {
    if (typeof stakeholderId !== "string" || !stakeholderId) return null;
    const rows = await readOnly(
        `SELECT s.id          AS depr_stakeholder_id,
                s.client_id   AS depr_client_id,
                s.first_name  AS first_name,
                s.last_name   AS last_name,
                s.email       AS email,
                s.designation AS designation,
                s.level       AS level,
                s.active      AS active
           FROM stakeholders s
          WHERE s.id = ?
          LIMIT 1`,
        [stakeholderId]
    );
    return rows[0] || null;
}

// Named contacts, which are not stakeholders: reception, finance, operations.
// Read for the people directory only. Nobody here can be invited to dChat
// without being made a client user first.
//
// NOTE ON dEpr's OWN SCHEMA, found while writing this and reported rather
// than worked around: client_contacts.client_id is varchar(10) while
// clients.id is varchar(20). A client id longer than ten characters can
// therefore have stakeholders but no contacts. That is dEpr's to fix if it
// ever matters; dChat only reads, so it simply returns nothing for such a
// client instead of failing.
async function listContacts(deprClientId) {
    if (typeof deprClientId !== "string" || !deprClientId) return [];
    const rows = await readOnly(
        `SELECT cc.first_name  AS first_name,
                cc.last_name   AS last_name,
                cc.type        AS type,
                cc.designation AS designation,
                cc.department  AS department,
                cc.email       AS email
           FROM client_contacts cc
          WHERE cc.client_id = ?
          ORDER BY cc.sort_order, cc.first_name`,
        [deprClientId]
    );
    return rows;
}

async function ping() {
    await readOnly("SELECT 1");
    return true;
}

module.exports = {
    // Exported so the unit test can prove the guard refuses a write without
    // needing a database. There is no write function to export.
    readOnly,
    listClients,
    listClientsWithDomains,
    getClient,
    domainsForClient,
    listStakeholders,
    primaryContact,
    getStakeholder,
    listContacts,
    ping,
};
