// ============================================================================
//  WHO IS "ALWAYS IN", AND WHO DECIDES IT.
//
//  THE THING THIS FILE FIXES. Phase 1 put every dAdmin Admin into every team,
//  and the first half of phase 2 did the same for every channel and every
//  group chat. dAdmin's Admin tier is not a small set and it is not managed
//  with dChat in mind: promoting somebody to Admin for an unrelated reason
//  would have put them into every client conversation in the suite, silently,
//  including rooms where clients discuss their own business. That is the
//  widest possible access being granted by a decision taken somewhere else.
//
//  So the list is now named, in one setting, and it is the ONLY source of it:
//  `always_in_every_team`, defaulting to the one person the build is for.
//  Teams, channels and group chats all read this and nothing else.
//
//  THE SETTING CAN ONLY NARROW, NEVER WIDEN. Somebody named here who is not
//  an Admin in dAdmin is skipped. Typing an id into a text box must not be a
//  way to grant blanket access to every client conversation in the company:
//  the tier is still the floor, and this chooses from inside it. A name that
//  is skipped is logged, so a setting that does nothing says so in the log
//  rather than looking like it worked.
//
//  NEVER PRIVATE CHATS. This list reaches teams, channels and groups. A one
//  to one DM is between its two people and nobody else. There is no way in
//  for anybody: the private chat review was the one exception and phase 5
//  removed it. Being "always in" was never a way around it and now there is
//  nothing left to go around.
//
//  NO EMPLOYEE ID IS LOGGED AS A NAME OR AN ADDRESS here, only the id itself,
//  which is what the setting holds and what the screen shows.
// ============================================================================

const dadmin = require("../../../server/auth/dadmin");
const { getSetting } = require("./settings");

const SETTING_KEY = "always_in_every_team";

// TWO LISTS, ONE SHAPE, AND THAT IS WHY THE KEY IS AN ARGUMENT.
//
// "Who is in every team" and "who is told about every escalation" are
// different questions, and an admin should be able to answer them
// differently even though both default to the same person. What they share
// is the parsing, the narrowing to the Admin tier, and the refusal of a
// named id that is not a live dChat employee - and that is the part worth
// having exactly once. The caller names the setting; everything below treats
// the two identically.
const ESCALATION_KEY = "escalation_always_notify";

// The setting holds employee ids separated by commas, so more than one person
// can be named without a second setting. Split, trimmed, uppercased and
// de-duplicated, because an id typed with a space or in lower case is the same
// id and a list that disagreed with itself would be a bug nobody could see.
function parseList(raw) {
    return [...new Set(
        String(raw || "")
            .split(/[,;\s]+/)
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
            .slice(0, 50)
    )];
}

async function alwaysInIds(key = SETTING_KEY) {
    try {
        return parseList(await getSetting(key));
    } catch (e) {
        console.error(`could not read the ${key} list:`, e.message);
        return [];
    }
}

// The named people who are really there to be added: live, dChat switched on,
// and Admin tier. Returns employee ids.
//
// Throws nothing. A directory we cannot reach means nobody is topped up on
// this call, which leaves the rows already in place correct, and is far better
// than a member list that will not load.
async function alwaysInEmployees(key = SETTING_KEY) {
    const wanted = await alwaysInIds(key);
    if (!wanted.length) return [];

    let staff = [];
    try {
        staff = await dadmin.listLiveEmployees();
    } catch (e) {
        console.error("could not read the directory for the always-in list:", e.message);
        return [];
    }

    const byId = new Map(staff.map((p) => [String(p.emp_id).toUpperCase(), p]));
    const out = [];

    for (const id of wanted) {
        const person = byId.get(id);
        if (!person) {
            console.warn(`${key} names ${id}, who is not a live dChat employee. Skipped.`);
            continue;
        }
        if (person.role !== "admin") {
            // The narrowing rule, out loud. This is the line that stops the
            // setting being a way to widen access past the Admin tier.
            console.warn(`${key} names ${id}, who is not an Admin. Skipped.`);
            continue;
        }
        out.push(person.emp_id);
    }

    return out;
}

module.exports = { SETTING_KEY, ESCALATION_KEY, parseList, alwaysInIds, alwaysInEmployees };
