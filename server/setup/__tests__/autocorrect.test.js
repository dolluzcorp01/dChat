// ============================================================================
//  THE TYPO FIXER: THE PROMISES MADE ON THE SCREEN.
//
//  Pavithran, 30 December. Four of them, and each one is a sentence the My
//  profile card says out loud:
//
//    nothing you type is sent anywhere,
//    the word list is in this browser only and never on our server,
//    it is off until you turn it on,
//    and it does not run on a phone.
//
//  The rules themselves are tested next to the code in
//  src/chat/autocorrect/rules.test.js, where every decision about when a
//  word may be rewritten has a case of its own. This file is about the
//  wiring around them, which is the part that could quietly break a
//  promise without any rule changing.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

test("the word lists are ours, with their licence beside them", () => {
    for (const where of ["en-us", "en-gb"]) {
        assert.ok(exists(`public/dict/${where}/index.aff`), `${where} has no rules file`);
        assert.ok(exists(`public/dict/${where}/index.dic`), `${where} has no word list`);
        // The licence is the condition of using them and this repo is public.
        const licence = read(`public/dict/${where}/LICENSE.txt`);
        assert.ok(licence.length > 1000, `${where} licence text is missing or truncated`);
        assert.match(licence, /SCOWL/, `${where} licence does not look like the SCOWL one`);
    }
    assert.match(read("public/dict/README.txt"), /MIT AND BSD/);
});

test("nothing the person types leaves the machine", () => {
    const dict = read("src/chat/autocorrect/dictionary.js");

    // The only fetches are for our own word lists, by a path with no
    // origin in it. A http call anywhere in this feature would be a word
    // somebody typed going to somebody else.
    const urls = [...dict.matchAll(/fetchText\(`([^`]+)`\)/g)].map((m) => m[1]);
    assert.equal(urls.length, 5, "the dictionary loader fetches something unexpected");
    for (const u of urls) {
        assert.match(u, /^\$\{BASE\}\/(en-(us|gb)\/index\.(aff|dic)|frequency\/english-top-10000\.txt)$/);
    }
    assert.ok(!/https?:\/\//.test(dict.replace(/\/\/[^\n]*/g, "")),
        "the dictionary loader names an address outside our own origin");

    for (const f of ["rules.js", "useAutocorrect.js", "myWords.js"]) {
        const src = read(`src/chat/autocorrect/${f}`);
        assert.ok(!/fetch\(|api\.(get|post|patch|put|delete)|XMLHttpRequest|navigator\.sendBeacon/
            .test(src), `${f} sends something somewhere`);
    }
});

test("the switch and the word list never reach the database", () => {
    // No route, no column, no handover. If any of these three ever gains
    // one, this feature stopped being a browser-only setting.
    const words = read("src/chat/autocorrect/myWords.js");
    assert.match(words, /window\.localStorage/);
    assert.ok(!/api\.|fetch\(/.test(words), "My words is talking to the server");

    const handovers = fs.readdirSync(path.join(ROOT, "sql/handover"));
    for (const f of handovers) {
        const sql = read(`sql/handover/${f}`);
        assert.ok(!/autocorrect|my_words|fix_typos/i.test(sql),
            `${f} puts the typo fixer in the database, and it is meant to stay in the browser`);
    }
});

test("it is off until somebody turns it on", () => {
    const words = read("src/chat/autocorrect/myWords.js");
    assert.match(words, /read\(keyFor\(who, "on"\), false\)/,
        "the switch no longer defaults to off");
});

test("it does not run on a phone", () => {
    const hook = read("src/chat/autocorrect/useAutocorrect.js");
    assert.match(hook, /\(pointer: coarse\)/);
    assert.match(hook, /const enabled = on && !touch\.current;/);

    // And the screen says why rather than showing a switch that does
    // nothing.
    const people = read("src/people/People.js");
    assert.match(people, /\(pointer: coarse\)/);
    assert.match(people, /Your keyboard already does this/);
});

test("signing out leaves none of it behind", () => {
    const session = read("src/session.js");
    assert.match(session, /import \{ forgetEverything \} from "\.\/chat\/autocorrect\/myWords"/);
    // Inside signOut, not somewhere that never runs.
    const out = session.slice(session.indexOf("const signOut ="), session.indexOf("const savePrefs"));
    assert.match(out, /forgetEverything\(\);/, "the word list outlives the session");
});

test("a fix always says what it changed, and can always be undone", () => {
    const composer = read("src/chat/Composer.js");
    assert.match(composer, /fixer\.chip && \(/, "a fix happens with nothing said about it");
    assert.match(composer, /onClick=\{fixer\.undo\}/, "the chip has no way back");

    const hook = read("src/chat/autocorrect/useAutocorrect.js");
    assert.match(hook, /e\.key === "z" \|\| e\.key === "Z"/, "Ctrl+Z does not undo a fix");
    // And it hands Ctrl+Z back the moment the box holds anything else.
    assert.match(hook, /box\.value !== fix\.after/);
});

test("the typing never waits for the dictionary", () => {
    // The letter is put in the box first and the check runs after it. A
    // check in front of setText would stall every keystroke behind a
    // megabyte of word list on the first one.
    const composer = read("src/chat/Composer.js");
    const onChange = composer.slice(composer.indexOf("const next = e.target.value;"));
    const setAt = onChange.indexOf("setText(next);");
    const considerAt = onChange.indexOf("fixer.consider(next");
    assert.ok(setAt > -1 && considerAt > setAt, "the check runs before the letter lands");
});

test("the engine is split out of the main bundle", () => {
    // Nobody who never turns this on downloads the spelling engine.
    const dict = read("src/chat/autocorrect/dictionary.js");
    assert.match(dict, /await import\(\s*\/\* webpackChunkName: "nspell" \*\/\s*"nspell"\)/);
    assert.ok(!/^import nspell/m.test(dict), "nspell is in the main bundle again");
});

// ── The list we wrote ourselves ──────────────────────────────────────────
//
//  Added 30 December, after the dictionary rule turned out to be too
//  strict to reach the typos people actually make. Everything here is
//  about the list staying honest: written by us, never rewriting a real
//  word, never offering a word that is not one, and never producing
//  something rude.

test("the typo list is ours, and says so", () => {
    const src = read("src/chat/autocorrect/commonTypos.js");
    assert.match(src, /WRITTEN HERE, NOT TAKEN FROM ANYWHERE/,
        "the note explaining where the pairs came from has gone");
    // A borrowed list would arrive as a dependency or a data file.
    assert.ok(!/require\(|import .* from/.test(src), "the list is pulling words in from somewhere");
});

test("every pair in the list is checked against the real dictionaries", () => {
    // This is the test that keeps a bad pair out of a message. It loads
    // the two word lists the browser loads and asks them about both
    // sides of every entry.
    const nspell = require("nspell");
    const dictPath = (p) => path.join(ROOT, "public/dict", p);
    const us = nspell(fs.readFileSync(dictPath("en-us/index.aff")),
                      fs.readFileSync(dictPath("en-us/index.dic")));
    const gb = nspell(fs.readFileSync(dictPath("en-gb/index.aff")),
                      fs.readFileSync(dictPath("en-gb/index.dic")));
    const known = (w) => us.correct(w) || gb.correct(w);

    const src = read("src/chat/autocorrect/commonTypos.js")
        .replace(/export (const|function)/g, "$1");
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function("module", "exports", `${src}; module.exports = { COMMON_TYPOS, NEVER_OUTPUT, isNeverOutput };`)(mod, mod.exports);
    const { COMMON_TYPOS, isNeverOutput } = mod.exports;

    const pairs = Object.entries(COMMON_TYPOS);
    assert.ok(pairs.length > 300, `the list has shrunk to ${pairs.length} pairs`);

    const wrong = [];
    for (const [typo, fix] of pairs) {
        // A key that is a real word would mean rewriting something
        // somebody meant. "ill" nearly became "I'll" this way.
        if (known(typo)) wrong.push(`${typo} is a real word`);
        if (!known(fix)) wrong.push(`${typo} -> ${fix}, which is not a word`);
        // Two letters is the floor, and only for the list: "ot", "fo"
        // and "si" each have one answer, where the dictionary would be
        // guessing.
        if (typo.length < 2) wrong.push(`${typo} is shorter than two letters`);
        if (/[^a-z']/.test(typo)) wrong.push(`${typo} has something odd in it`);
        if (typo === fix.toLowerCase()) wrong.push(`${typo} changes nothing`);
        if (isNeverOutput(fix)) wrong.push(`${typo} -> ${fix}, which is on the never list`);
    }
    assert.deepEqual(wrong, [], `bad pairs in the typo list: ${wrong.join("; ")}`);
});

test("nothing dChat writes is a swear word, by any route", () => {
    const typos = read("src/chat/autocorrect/commonTypos.js");
    const rules = read("src/chat/autocorrect/rules.js");

    assert.match(typos, /export const NEVER_OUTPUT/);
    // The guard is applied on the list path and on the dictionary path.
    assert.match(typos, /if \(!fix \|\| isNeverOutput\(fix\)\) return null;/);
    assert.match(rules, /if \(isNeverOutput\(s\)\) return null;/,
        "a rude word close to the typo no longer abandons the fix");
    assert.match(rules, /if \(!fix \|\| isNeverOutput\(fix\)\) return null;/);
});

test("my words, then the list, then the dictionary, in that order", () => {
    const rules = read("src/chat/autocorrect/rules.js");
    const fixFor = rules.slice(rules.indexOf("export function fixFor"));
    const mineAt = fixFor.indexOf("fromMyWords(word, myWords)");
    const listAt = fixFor.indexOf("fromCommonTypos(word)");
    const dictAt = fixFor.indexOf("suggest(word)");
    assert.ok(mineAt > -1, "fixFor no longer asks the person's own words at all");
    assert.ok(listAt > mineAt, "the typo list is asked before the person's own words");
    assert.ok(dictAt > listAt, "the dictionary is consulted before the list");

    // And the box takes that path without awaiting anything.
    const hook = read("src/chat/autocorrect/useAutocorrect.js");
    assert.match(hook, /let fix = fixFor\(found\.word, \{ myWords: mine \}\);/);
    assert.match(hook, /if \(!fix\) \{[\s\S]{0,600}await ensureDictionaries\(\)/);
    assert.match(hook, /fix = fixFor\(found\.word, \{ \.\.\.dict, myWords: mine \}\);/,
        "the dictionary call no longer carries the person's own words");
});

test("a word of the person's own is never written over a real word", () => {
    // THE ONE WAY THIS FEATURE COULD DO REAL DAMAGE. Somebody adds "fro",
    // and every "for" they type turns into it. The guard is that the
    // typed word must be unknown to BOTH dictionaries before one of their
    // words may replace it, and that guard cannot be skipped by the fast
    // path: with no dictionary to hand, fixFor answers nothing.
    const rules = read("src/chat/autocorrect/rules.js");
    const fixFor = rules.slice(rules.indexOf("export function fixFor"),
                               rules.indexOf("const listed = fromCommonTypos"));
    assert.match(fixFor, /if \(!known\) return null;/,
        "a word of the person's own can be written in before the dictionary has loaded");
    assert.match(fixFor, /if \(known\(word\)\) return null;/,
        "a real word can be rewritten into one of the person's own");
    assert.match(fixFor, /if \(word\.length < MIN_LENGTH_MY_WORDS\) return null;/);
    assert.match(fixFor, /isNeverOutput\(mine\)/,
        "a rude word on the person's own list could be written into a message");
});

test("three letters is the floor for the person's own words, and only for them", () => {
    const rules = read("src/chat/autocorrect/rules.js");
    assert.match(rules, /export const MIN_LENGTH_MY_WORDS = 3;/);
    assert.match(rules, /export const MIN_LENGTH = 4;/,
        "the dictionary path no longer needs four letters");
    assert.match(rules, /if \(fromMyWords\(word, myWords\)\) floor = MIN_LENGTH_MY_WORDS;/,
        "skipWhy throws a three letter word away before my words get a look at it");
});

test("the My words card says it corrects towards them, not only that it keeps them", () => {
    // The screen is the promise. A list that now rewrites words has to
    // say so where somebody adds one, or the first fix is a surprise.
    const people = read("src/people/People.js");
    const card = people.slice(people.indexOf("My words"), people.indexOf("Add a word"));
    assert.match(card, /corrects\s+towards/, "the card still says the list only stops changes");
    assert.match(card, /ayw/, "the card does not show what a correction looks like");
    assert.match(card, /one slip/, "the card does not say how close a word has to be");
    assert.match(card, /never on our server/, "the card has lost the promise about the server");
    assert.match(card, /cleared/, "the card has lost the promise about signing out");
});

// ── The frequency list and the tie-break ────────────────────────────────

test("the frequency list is ours, with its licence and its sources named", () => {
    assert.ok(exists("public/dict/frequency/english-top-10000.txt"));
    const notice = read("public/dict/frequency/NOTICE.txt");
    assert.match(notice, /most-common-words-by-language/);
    assert.match(notice, /Licence: MIT/);
    // The package builds on Wiktionary, which is share alike, and that
    // belongs on the record whatever the package's own licence says.
    assert.match(notice, /CC BY-SA 3\.0/);
    assert.match(notice, /RANK, NOT COUNTS/);

    const list = read("public/dict/frequency/english-top-10000.txt").trim().split("\n");
    assert.equal(list.length, 10000, "the frequency list is not the one we shipped");
    assert.equal(list[0].trim(), "the", "the list is no longer in order of how common a word is");
});

test("a tie is only broken when one word is ten times commoner", () => {
    const rules = read("src/chat/autocorrect/rules.js");
    assert.match(rules, /export const TIMES_AHEAD = 10;/);
    assert.match(rules, /if \(best <= 0 \|\| next < best \* TIMES_AHEAD\) return null;/,
        "the ten times rule has gone, so a close call is being guessed at");

    // And a word nobody uses is treated as a long way down rather than
    // as missing, which would make every unknown word win its tie.
    const dict = read("src/chat/autocorrect/dictionary.js");
    assert.match(dict, /const UNRANKED = 1000000;/);
    assert.match(dict, /ranks\.get\(String\(word \|\| ""\)\.toLowerCase\(\)\) \|\| UNRANKED/);
});

test("the missed words list is a development thing and never ships", () => {
    const hook = read("src/chat/autocorrect/useAutocorrect.js");
    assert.match(hook, /const TELL_ME = process\.env\.NODE_ENV !== "production";/,
        "the missed words log is not fenced to development");
    assert.match(hook, /if \(!TELL_ME\) return;/);

    // One word, and nothing around it. A log that carried the sentence
    // would be carrying message text, which CLAUDE.md forbids outright.
    const fn = hook.slice(hook.indexOf("function noteMissed"), hook.indexOf("export default"));
    assert.ok(!/text|found\.start|conversation|room|box\.value/.test(fn),
        "the missed words log is printing more than the single word");
    assert.equal((fn.match(/console\./g) || []).length, 1, "it prints more than once");
});
