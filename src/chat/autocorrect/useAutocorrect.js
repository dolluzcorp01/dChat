// ============================================================================
//  AUTOCORRECT ON SPACE, FOR THE MESSAGE BOX, ON A DESKTOP.
//
//  WHAT IT DOES. When a word is finished with a space, a newline or one of
//  , . ; : ! ? this looks at the word just typed. If both dictionaries
//  refuse it and they agree on exactly one word that is a single slip
//  away, that word is put in its place and a chip appears saying what
//  changed, with Undo on it. Ctrl+Z does the same thing.
//
//  EVERYTHING ELSE IS LEFT ALONE, and rules.js is where the reasons live.
//
//  NOT ON A PHONE. A touch keyboard does its own correcting and two of
//  them fighting over the same word is how a message ends up saying
//  something nobody wrote. Coarse pointer means no autocorrect, and that
//  is a device question rather than a screen-width one, so a small window
//  on a laptop keeps it.
//
//  THE TYPING NEVER WAITS FOR THE DICTIONARY. The letter goes in first and
//  the check runs after it, so the box stays as fast as it was even while
//  a megabyte of word list is still loading. A fix lands a frame or two
//  later, which reads as the same beat as a phone keyboard's.
//
//  ABOUT Ctrl+Z, WHICH IS THE FIDDLY PART. Writing into a React textarea
//  from code throws away the browser's own undo history, so Ctrl+Z after a
//  fix would otherwise do nothing or jump much further back than anybody
//  expects. We hold the one last fix and undo it ourselves, and only while
//  the box still holds exactly what we wrote. The moment the person types
//  anything else, Ctrl+Z goes back to being the browser's.
// ============================================================================

import { useCallback, useEffect, useRef, useState } from "react";

import { ensureDictionaries } from "./dictionary";
import { isOn, wordSet } from "./myWords";
import { fixFor, isBoundary, skipWhy, wordEndingAt } from "./rules";

// How long the chip stays before it fades. Long enough to read and press,
// short enough not to become furniture above the box.
const CHIP_MS = 7000;

// ── THE MISSED WORDS LIST, AND IT NEVER SHIPS ────────────────────────────
//
//  Pavithran asked for a way to collect the words the fixer leaves alone,
//  so the common ones can be added to commonTypos.js by hand. It prints
//  them in the browser console, nowhere else, and only while NODE_ENV is
//  not production: the build that goes to the server has this compiled
//  out of it entirely.
//
//  WHY IT IS FENCED THAT HARD. CLAUDE.md says a log never carries message
//  text, and a word somebody typed IS message text. On a laptop running
//  the dev server that is a reasonable trade for a list we can act on. On
//  the live server it is not a trade at all, so it cannot happen there.
//
//  What it prints is one lower case word that no dictionary recognises
//  and that is not a name dChat knows. It never prints the sentence
//  around it, who it was to, or which room it was in.
const TELL_ME = process.env.NODE_ENV !== "production";
const missed = new Set();

function noteMissed(word) {
    if (!TELL_ME) return;
    const one = String(word || "").toLowerCase();
    if (missed.has(one)) return;
    missed.add(one);
    // eslint-disable-next-line no-console
    console.log(
        `%cdChat autocorrect%c left "${one}" alone. Missed so far: ${[...missed].join(", ")}`,
        "color:#C4430A;font-weight:700", "color:inherit"
    );
}

function coarsePointer() {
    try {
        return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    } catch (e) {
        return false;
    }
}

export default function useAutocorrect({ who, names, boxRef, setText }) {
    // Read once. The switch is in My profile and a change there reloads
    // the value through the storage event below.
    const [on, setOn] = useState(() => isOn(who));
    const [chip, setChip] = useState(null);

    const touch = useRef(coarsePointer());
    const lastFix = useRef(null);
    const timer = useRef(null);

    const enabled = on && !touch.current;

    // THE SWITCH IS ON ANOTHER SCREEN. My profile writes to local storage
    // and tells this tab about it; the storage event covers the other
    // tabs. Without this somebody turns it on and nothing happens until
    // they reload, which reads as the switch being broken.
    useEffect(() => {
        const reread = () => setOn(isOn(who));
        window.addEventListener("storage", reread);
        window.addEventListener("dchat:autocorrect", reread);
        return () => {
            window.removeEventListener("storage", reread);
            window.removeEventListener("dchat:autocorrect", reread);
        };
    }, [who]);

    // THE WORD LIST IS FETCHED THE MOMENT THE SWITCH IS ON, not at the
    // first typo. Half a megabyte arriving in the middle of somebody's
    // sentence is the one way to make this feel slow.
    useEffect(() => {
        if (!enabled) return;
        ensureDictionaries().catch(() => {
            // A dictionary that will not load leaves the box exactly as it
            // was. Nothing is said: a toast about a word list is noise in
            // the middle of writing to a client.
        });
    }, [enabled]);

    useEffect(() => () => clearTimeout(timer.current), []);

    const showChip = useCallback((next) => {
        setChip(next);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setChip(null), CHIP_MS);
    }, []);

    const putCaret = useCallback((at) => {
        const box = boxRef.current;
        if (!box) return;
        window.requestAnimationFrame(() => {
            try {
                box.setSelectionRange(at, at);
            } catch (e) {
                // A box that has gone is a box nobody is typing in.
            }
        });
    }, [boxRef]);

    // ── The fix itself ───────────────────────────────────────────────────
    const consider = useCallback(async (text, caret) => {
        if (!enabled) return;
        if (typeof text !== "string" || typeof caret !== "number" || caret < 2) return;

        // The boundary key is the one just typed, so the word ends in
        // front of it.
        if (!isBoundary(text[caret - 1])) return;

        const found = wordEndingAt(text, caret - 1);
        if (!found) return;
        // Read once and handed to both, because this is the one thing in
        // the path that touches local storage.
        const mine = wordSet(who);
        if (skipWhy(found.word, text, found.start, { names, myWords: mine })) return;

        // THE LIST FIRST, AND IT NEEDS NOTHING LOADED. A typo we know by
        // name is answered from memory, so these are fixed from the first
        // keystroke of a session, before half a megabyte of word list has
        // finished arriving. My words are passed in here too: when one of
        // them is a slip away, fixFor holds its answer back until the
        // dictionary can confirm the typed word is not a real word, and
        // the dictionary call below is where it lands.
        let fix = fixFor(found.word, { myWords: mine });

        if (!fix) {
            // Not one we know. Now the dictionary, which may not be here
            // yet, and everything after this point has been awaited.
            let dict;
            try {
                dict = await ensureDictionaries();
            } catch (e) {
                return;
            }
            fix = fixFor(found.word, { ...dict, myWords: mine });
            if (!fix) {
                // Worth telling somebody about only if it is genuinely
                // unknown. A word both dictionaries accept was never a
                // typo and belongs in nobody's list.
                if (!dict.known(found.word)) noteMissed(found.word);
                return;
            }
        }

        // THE PERSON HAS KEPT TYPING. The dictionary path is awaited, so
        // the box may hold a different sentence by now. Writing the fix
        // into that would move their words about, so it is dropped: the
        // next word they finish gets its own chance.
        const box = boxRef.current;
        if (!box || box.value !== text) return;

        const after = text.slice(0, found.start) + fix + text.slice(found.end);
        const moved = after.length - text.length;

        lastFix.current = { before: text, after, caret: caret + moved, was: found.word, now: fix };
        setText(after);
        putCaret(caret + moved);
        showChip({ was: found.word, now: fix });
    }, [enabled, names, who, boxRef, setText, putCaret, showChip]);

    // ── Undo ─────────────────────────────────────────────────────────────
    const undo = useCallback(() => {
        const fix = lastFix.current;
        const box = boxRef.current;
        if (!fix || !box || box.value !== fix.after) return false;

        setText(fix.before);
        putCaret(fix.caret - (fix.after.length - fix.before.length));
        lastFix.current = null;
        setChip(null);
        clearTimeout(timer.current);
        if (box.focus) box.focus();
        return true;
    }, [boxRef, setText, putCaret]);

    // Ctrl+Z, or Cmd+Z. Only while the box still holds our fix: after
    // that the browser's own undo is the right one and this stands aside.
    const onKeyDown = useCallback((e) => {
        if (!enabled) return false;
        const isUndo = (e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "z" || e.key === "Z");
        if (!isUndo) return false;
        if (!lastFix.current) return false;
        if (!undo()) return false;
        e.preventDefault();
        return true;
    }, [enabled, undo]);

    const dismissChip = useCallback(() => {
        setChip(null);
        clearTimeout(timer.current);
    }, []);

    return { enabled, chip, consider, undo, onKeyDown, dismissChip };
}
