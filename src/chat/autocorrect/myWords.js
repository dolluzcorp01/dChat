// ============================================================================
//  THE SWITCH AND THE WORD LIST, IN THIS BROWSER AND NOWHERE ELSE.
//
//  NO SQL, NO SERVER, BY INSTRUCTION. Both settings live in this browser's
//  local storage. That means they do not follow somebody to another
//  machine, which is the price, and it also means dChat's database never
//  holds a list of words a person types, which is the point.
//
//  WHY THE LIST IS WIPED AT SIGN-OUT. A word somebody adds is whatever
//  their message needed: a drug, a condition, or a patient's surname. On a
//  shared laptop that list would outlive the session and tell the next
//  person what the last one was writing about. So signing out clears it,
//  and there is a Forget my words button for clearing it sooner. That was
//  Pavithran's decision on 30 December, taken knowing the list has to be
//  built again after each sign-out.
//
//  KEYED BY PERSON. Two people on one laptop do not share a switch or a
//  list, even before the sign-out wipe gets a chance to run.
// ============================================================================

const PREFIX = "dchat.autocorrect";

const canStore = () => {
    try {
        return typeof window !== "undefined" && Boolean(window.localStorage);
    } catch (e) {
        // Storage can throw rather than be absent: a browser with cookies
        // and site data switched off does exactly that.
        return false;
    }
};

const keyFor = (who, what) => `${PREFIX}.${what}:${who || "nobody"}`;

function read(key, fallback) {
    if (!canStore()) return fallback;
    try {
        const raw = window.localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
    } catch (e) {
        return fallback;
    }
}

function write(key, value) {
    if (!canStore()) return;
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        // A full or locked storage must not break typing.
    }
}

// ── The switch ───────────────────────────────────────────────────────────
// OFF UNTIL SOMEBODY TURNS IT ON. A feature that rewrites what people
// write does not arrive switched on, whatever the default would do for
// adoption.
export function isOn(who) {
    return read(keyFor(who, "on"), false) === true;
}

export function setOn(who, on) {
    write(keyFor(who, "on"), Boolean(on));
}

// ── My words ─────────────────────────────────────────────────────────────
export function myWords(who) {
    const list = read(keyFor(who, "words"), []);
    return Array.isArray(list) ? list.filter((w) => typeof w === "string" && w) : [];
}

// Stored lower case and compared lower case, so adding "Metformin" also
// covers "metformin". The capital rules decide the rest.
export function addWord(who, word) {
    const one = String(word || "").trim().toLowerCase();
    if (!one || /[^a-z'\u2019-]/.test(one)) return myWords(who);
    const list = myWords(who);
    if (list.includes(one)) return list;
    const next = [...list, one].sort();
    write(keyFor(who, "words"), next);
    return next;
}

export function removeWord(who, word) {
    const one = String(word || "").trim().toLowerCase();
    const next = myWords(who).filter((w) => w !== one);
    write(keyFor(who, "words"), next);
    return next;
}

export function wordSet(who) {
    return new Set(myWords(who));
}

// ── Forgetting ───────────────────────────────────────────────────────────
// The button clears one person's list. Signing out clears everything this
// browser holds for the feature, for everybody, because the person
// signing out may not be the only one who has used this laptop and
// because the session has no business leaving anything behind.
export function forgetWords(who) {
    write(keyFor(who, "words"), []);
}

export function forgetEverything() {
    if (!canStore()) return;
    try {
        const doomed = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
            const k = window.localStorage.key(i);
            if (k && k.startsWith(PREFIX)) doomed.push(k);
        }
        for (const k of doomed) window.localStorage.removeItem(k);
    } catch (e) {
        // Nothing to do: there is no other copy to clear.
    }
}

export const STORAGE_PREFIX = PREFIX;
