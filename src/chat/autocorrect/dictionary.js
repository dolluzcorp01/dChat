// ============================================================================
//  THE WORD LISTS, FETCHED ONCE AND KEPT IN MEMORY.
//
//  WHERE THEY COME FROM. public/dict holds the standard Hunspell lists for
//  American and British English, copied in at build time from the npm
//  packages dictionary-en and dictionary-en-gb. They are SCOWL, licensed
//  MIT and BSD, and the licence text sits beside each one because that is
//  the condition and because this repository is public.
//
//  NOTHING LEAVES THE MACHINE. The lists are served from our own origin
//  like any other file in the build, so no third party learns that dChat
//  was opened, and the checking itself happens in this browser. There is
//  no API, no key and no request to anybody.
//
//  BOTH SPELLINGS ARE RIGHT. "organise" and "organize" are each correct in
//  one list and wrong in the other, so a word is only a typo when BOTH
//  lists refuse it. That needs two engines: feeding the second list into
//  the first one's engine looks like it works and quietly breaks it, which
//  cost an hour to find.
//
//  WHAT IT COSTS. About 380 KB over the wire, once, then cached by the
//  browser like any other static file. Building the two engines takes
//  roughly a third of a second and holds about 35 MB. None of it happens
//  until somebody has the switch on and starts typing.
// ============================================================================

const BASE = `${process.env.PUBLIC_URL || ""}/dict`;

let pending = null;

async function fetchText(url) {
    const r = await fetch(url, { credentials: "omit", cache: "force-cache" });
    if (!r.ok) throw new Error(`dictionary ${url} came back ${r.status}`);
    return r.text();
}

async function build() {
    // The engine is split out of the main bundle: nobody who never turns
    // this on ever downloads it.
    const mod = await import(/* webpackChunkName: "nspell" */ "nspell");
    const nspell = mod.default || mod;

    const [usAff, usDic, gbAff, gbDic, common] = await Promise.all([
        fetchText(`${BASE}/en-us/index.aff`),
        fetchText(`${BASE}/en-us/index.dic`),
        fetchText(`${BASE}/en-gb/index.aff`),
        fetchText(`${BASE}/en-gb/index.dic`),
        fetchText(`${BASE}/frequency/english-top-10000.txt`),
    ]);

    const us = nspell(usAff, usDic);
    const gb = nspell(gbAff, gbDic);

    // HOW COMMON A WORD IS, as a position in a list rather than a count.
    // It breaks a tie between two real words that are each one slip from
    // the same typo, and only when one of them is far ahead. A word that
    // is not in the top ten thousand is treated as a long way down, which
    // is the cautious reading rather than a flattering one. See
    // public/dict/frequency/NOTICE.txt.
    const ranks = new Map();
    common.split("\n").forEach((line, i) => {
        const word = line.trim().toLowerCase();
        if (word && !ranks.has(word)) ranks.set(word, i + 1);
    });
    const UNRANKED = 1000000;

    return {
        // Known to EITHER list. This is the cheap call, about a
        // microsecond, and it runs on every finished word.
        known(word) {
            return us.correct(word) || gb.correct(word);
        },
        // The expensive one, about twenty milliseconds per list, so it
        // only ever runs on a word both lists have already refused.
        suggest(word) {
            return [...us.suggest(word), ...gb.suggest(word)];
        },
        rank(word) {
            return ranks.get(String(word || "").toLowerCase()) || UNRANKED;
        },
    };
}

// One load per page, shared by every caller, and a failed load is not
// cached: a dropped connection on the first try must not switch the
// feature off for the rest of the session.
export function ensureDictionaries() {
    if (!pending) {
        pending = build().catch((e) => {
            pending = null;
            throw e;
        });
    }
    return pending;
}

// Tests and the switch being turned off again.
export function forgetDictionaries() {
    pending = null;
}
