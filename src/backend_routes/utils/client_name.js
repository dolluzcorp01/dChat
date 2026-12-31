// ============================================================================
//  WHAT TO CALL A CLIENT USER WHO HAS NO NAME.
//
//  A client user is created from an email address. The first and last name
//  come from dEpr, and when dEpr has never heard of that person - a typed
//  address, which Configure Clients allows on purpose - both are empty.
//
//  EVERY SCREEN THEN SHOWED THE RAW ADDRESS. Found by testing on 31
//  December: "sarah.mathews@gmail.com" as the name on the People list, on
//  the command centre's member lists, on every line of the audit log, and
//  on the task lines that say who a task was handed to. The address was
//  built into `name`, so it went wherever a name went, including to
//  people who are deliberately never given addresses: a client sees the
//  people on their team, and is told nothing else about them.
//
//  A personal address is also the one thing in this product most likely to
//  be a real person's private gmail. Putting it in a label meant it ended
//  up in exports, in screenshots and in anything anybody pasted.
//
//  SO THE FALLBACK IS THE PART BEFORE THE @, AND NEVER THE WHOLE ADDRESS.
//  "sarah.mathews" says enough to tell two people apart and carries no
//  domain, no provider and nothing that can be written to. It is left
//  exactly as it is written rather than prettified: turning it into
//  "Sarah Mathews" would be the product inventing a name for somebody and
//  then showing it as though it were theirs.
//
//  AND IF THERE IS NO ADDRESS EITHER, the fallback is two plain words. An
//  empty label on a row is worse than a vague one.
//
//  ONE PLACE. Every route that builds a client user's name calls this, so
//  the day this rule changes it changes once. A test says so.
// ============================================================================

const NOBODY = "Client user";

// The part before the @, or "" if there is not one worth showing.
function beforeTheAt(email) {
    const at = String(email || "").trim();
    if (!at) return "";
    const cut = at.indexOf("@");
    // No @ at all: it is not an address, so whatever it is stands as it is.
    if (cut < 0) return at;
    return at.slice(0, cut).trim();
}

// The name to show for a client user row, given whatever the database had.
// Takes the row itself, because that is what every caller already holds.
function clientName(row, fallback = NOBODY) {
    if (!row) return fallback;
    const full = `${row.first_name || ""} ${row.last_name || ""}`.trim();
    if (full) return full;
    return beforeTheAt(row.email || row.client_email) || fallback;
}

// The same rule when the caller has the three pieces rather than a row.
function clientNameOf(firstName, lastName, email, fallback = NOBODY) {
    return clientName({ first_name: firstName, last_name: lastName, email }, fallback);
}

module.exports = { clientName, clientNameOf, beforeTheAt, NOBODY };
