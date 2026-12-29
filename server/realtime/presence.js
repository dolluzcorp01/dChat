// ============================================================================
//  WHO IS ONLINE. A dot, and nothing more than a dot.
//
//  WHY IT IS IN MEMORY AND NOT IN A TABLE. Presence is true for as long as a
//  socket is open and false the instant the process restarts, and that is
//  the honest answer: a row saying somebody is online survives a crash and
//  then lies until they next sign in. CLAUDE.md pins dChat to ONE pm2
//  process in fork mode, so one process holds every connection and this map
//  is the whole truth. The day that stops being true this moves to Redis,
//  and the note is here so the next person knows why it would have to.
//
//  COUNTED, NOT FLAGGED. Somebody with dChat open in three tabs is one
//  person online, and closing one tab must not turn their dot off. So each
//  key keeps a count of open sockets and goes offline at zero.
//
//  WHAT A CLIENT IS TOLD, from the F1 screens: "Clients see only an online
//  or away dot. Online hours and reports are admin-only." So this holds a
//  boolean per person and no timestamps, no session lengths and no history.
//  There is nothing in here to build a report out of, which is the point.
//
//  AWAY IS THE BROWSER'S WORD, NOT THE SERVER'S. The server knows connected
//  or not. A tab that has been hidden for a while says so with an event and
//  this records it, because a dot that says online for somebody who walked
//  away at lunchtime is worse than no dot.
// ============================================================================

// member_key -> { sockets: Set<string>, away: Set<string> }
const live = new Map();

// ── WHAT A PERSON HAS SAID ABOUT THEMSELVES ──────────────────────────────
//
// Presence above is a REPORT: a socket is open or it is not. This is a
// DECISION, from the Status card on F1 page 6: Online, Away, or Do not
// disturb for an hour. A decision beats a report while it lasts, because
// somebody who has said they are busy is busy whatever their tabs are
// doing.
//
// member_key -> { choice: 'auto'|'away'|'dnd', dnd_until_ms, status_message }
//
// IT IS LOADED FROM THE DATABASE, not invented here. The gateway reads it
// when a person connects and the profile route writes it when they change
// it, so a restart does not forget that somebody went quiet at 4:55. This
// map is the fast copy, and person_pref is the truth.
//
// A NOTE SURVIVES THEIR LAST TAB CLOSING. An offline person still has a
// status message, and their do not disturb hour still runs out at the time
// they set it rather than when they shut the laptop.
const notes = new Map();

function entry(key) {
    let found = live.get(key);
    if (!found) {
        found = { sockets: new Set(), away: new Set() };
        live.set(key, found);
    }
    return found;
}

// What one person's dot should be. 'offline' is also what an unknown key
// gets, which is what somebody who has never signed in should look like.
function statusOf(memberKey, now = Date.now()) {
    // DO NOT DISTURB OUTRANKS EVERYTHING, offline included. Somebody who
    // set an hour of quiet and then closed the laptop is quiet, not gone:
    // showing them offline would invite a message that says "are you
    // there?" to somebody who has already answered that.
    const note = notes.get(memberKey);
    if (note && note.choice === "dnd" && Number(note.dnd_until_ms) > now) return "dnd";

    const found = live.get(memberKey);
    if (!found || found.sockets.size === 0) return "offline";

    // Said away, so away, whatever the tabs are doing.
    if (note && note.choice === "away") return "away";

    // Away only when EVERY open tab says away. One active tab is a person
    // at their desk, whatever the others are doing.
    return found.away.size >= found.sockets.size ? "away" : "online";
}

// Returns true when the dot changed, so the gateway can emit only when
// there is something to say rather than on every tab open.
function join(memberKey, socketId) {
    if (!memberKey || !socketId) return false;
    const before = statusOf(memberKey);
    entry(memberKey).sockets.add(socketId);
    return statusOf(memberKey) !== before;
}

function leave(memberKey, socketId) {
    if (!memberKey || !socketId) return false;
    const found = live.get(memberKey);
    if (!found) return false;

    const before = statusOf(memberKey);
    found.sockets.delete(socketId);
    found.away.delete(socketId);
    if (found.sockets.size === 0) live.delete(memberKey);
    return statusOf(memberKey) !== before;
}

function setAway(memberKey, socketId, away) {
    if (!memberKey || !socketId) return false;
    const found = live.get(memberKey);
    if (!found || !found.sockets.has(socketId)) return false;

    const before = statusOf(memberKey);
    if (away) found.away.add(socketId);
    else found.away.delete(socketId);
    return statusOf(memberKey) !== before;
}

// ── Their own words about themselves ─────────────────────────────────────
// Returns true when the dot changed, so the caller emits only when there is
// something to say.
function setNote(memberKey, note) {
    if (!memberKey) return false;
    const before = statusOf(memberKey);
    const choice = note && ["auto", "away", "dnd"].includes(note.choice)
        ? note.choice : "auto";
    const next = {
        choice,
        dnd_until_ms: Number(note && note.dnd_until_ms) || 0,
        status_message: String((note && note.status_message) || "").slice(0, 80),
    };
    // Nothing to remember is better than a row of defaults: the map is read
    // on every dot and an empty note is the ordinary case.
    if (next.choice === "auto" && !next.status_message) notes.delete(memberKey);
    else notes.set(memberKey, next);
    return statusOf(memberKey) !== before;
}

function noteOf(memberKey, now = Date.now()) {
    const note = notes.get(memberKey);
    if (!note) return { choice: "auto", dnd_until_ms: 0, status_message: "" };
    const live_dnd = note.choice === "dnd" && Number(note.dnd_until_ms) > now;
    return {
        choice: live_dnd ? "dnd" : (note.choice === "away" ? "away" : "auto"),
        dnd_until_ms: live_dnd ? Number(note.dnd_until_ms) : 0,
        status_message: note.status_message,
    };
}

// The notes of a named list of people, for a screen that draws them beside
// names. Same rule as statusFor: the caller has already decided who this
// person may know about.
function notesFor(memberKeys, now = Date.now()) {
    const out = {};
    for (const key of Array.isArray(memberKeys) ? memberKeys : []) {
        out[key] = noteOf(key, now);
    }
    return out;
}

// The status of a named list of people. The caller has already worked out
// who the asker is allowed to know about; this never answers "everybody
// online", because that would be a list of the whole company to anybody who
// asked for it, clients included.
function statusFor(memberKeys) {
    const out = {};
    for (const key of Array.isArray(memberKeys) ? memberKeys : []) {
        out[key] = statusOf(key);
    }
    return out;
}

// Tests only. A process that has been through a few cases should not carry
// its ghosts into the next one.
function reset() {
    live.clear();
    notes.clear();
}

module.exports = {
    join, leave, setAway, statusOf, statusFor, reset,
    setNote, noteOf, notesFor,
};
