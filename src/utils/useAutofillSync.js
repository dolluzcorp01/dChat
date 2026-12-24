import { useCallback, useEffect, useRef, useState } from "react";

// ─────────────────────────────────────────────────────────────────────────
//  useAutofillSync - reconcile React state with browser-autofilled inputs.
//
//  THE BUG THIS EXISTS FOR
//  A controlled input takes its value from state, and state only changes when
//  onChange fires. A browser filling saved credentials writes straight to the
//  DOM WITHOUT firing one. So the field visibly holds an email and a password
//  while React still believes both are empty - and a submit button gated on
//  that state stays disabled, with nothing on screen explaining why. The only
//  way out is to type into a field that already looks correct.
//
//  You cannot reproduce this by clicking through the app. It happens only to
//  users who have a saved password, which is most of them. That is exactly why
//  it needs a comment and a test rather than being "obviously fine".
//
//  THE SECOND HALF OF THE BUG, found in real Chrome on 24 December 2026 and
//  the reason this file was rewritten.
//
//  Reading el.value is NOT ENOUGH. Chrome deliberately hides an autofilled
//  value from JavaScript until the person has interacted with the page: until
//  then el.value is the empty string, even though the field visibly holds an
//  email and the password dots are on screen. It is an anti-fingerprinting
//  measure, and it is working as designed.
//
//  So the old version detected the fill perfectly well - the animation fired
//  on time - and then asked the one question Chrome will not answer, got ""
//  back, concluded nothing had changed, and left the button grey. Clicking
//  anywhere on the page counted as the interaction, Chrome started telling
//  the truth, and the next sweep enabled the button. That is exactly the
//  "stays grey until I click anywhere" that was reported.
//
//  WHAT IT DOES INSTEAD. It stops asking what the value is and asks whether
//  the browser filled the field at all, which Chrome answers honestly through
//  the :-webkit-autofill pseudo-class. A field the browser has filled counts
//  as filled, so the button is live on arrival. The real values are read at
//  submit time, where the click itself is the interaction that unseals them,
//  and validated there.
//
//  HOW IT DETECTS THE FILL - four independent nets, because no single one
//  covers every browser:
//    1. A short settle window of timeouts. One frame is too early; Chrome
//       fills shortly AFTER first paint. A bounded settle, not a poll.
//    2. `animationstart` from the :-webkit-autofill keyframe declared in the
//       stylesheet. The keyframe has to animate something REAL - a from/to
//       pair that changes nothing gets optimised away and never fires.
//       outline-color is the inert choice: nothing is drawn, because
//       outline-style is none.
//    3. A capture-phase pointerdown on the document. Every browser sets the
//       pseudo-class; not every browser fires the animation.
//    4. matches(":-webkit-autofill") read directly at each of the above, so a
//       missed animation still cannot hide a filled field.
//
//  AND HOW IT LETS GO. A flag that cannot be cleared is worse than no flag:
//  it would keep the button orange over a field somebody has just emptied.
//  So the flag is dropped the moment a value can be read, or the moment the
//  pseudo-class goes away, and clear() drops all of them at once.
//
//  What does NOT drop it is the mere arrival of an input event. Chrome fires
//  one a few seconds after filling, carrying the real value, and re-seals the
//  field five milliseconds later; treating that as "somebody is editing"
//  turned the button grey again a moment after it had gone live. An input
//  event means look again, not assume empty.
//
//  Usage:
//    const emailRef = useRef(null);
//    const passRef  = useRef(null);
//    const autofill = useAutofillSync([
//      { name: "email",    ref: emailRef, value: email,    set: setEmail },
//      { name: "password", ref: passRef,  value: password, set: setPassword },
//    ]);
//    const emailFilled = Boolean(email.trim()) || autofill.filled.email;
// ─────────────────────────────────────────────────────────────────────────

// jsdom does not know this pseudo-class and throws a SyntaxError rather than
// returning false, so every read of it goes through here.
export function isAutofilled(el) {
    if (!el || typeof el.matches !== "function") return false;
    try {
        return el.matches(":-webkit-autofill");
    } catch (_) {
        return false;
    }
}

/**
 * @param {Array<{name: string, ref: object, value: string, set: Function}>} fields
 * @returns {{filled: Object, clear: Function, recheck: Function}}
 */
export default function useAutofillSync(fields) {
    // Read through a ref so the effect mounts exactly once. The array is
    // rebuilt on every render; its CONTENTS matter, its identity does not -
    // depending on it would tear the listeners down and rebuild them each
    // keystroke.
    const latest = useRef(fields);
    latest.current = fields;

    // Which fields the browser has filled behind our back and will not yet
    // let us read. NOT "which fields have a value": the moment a value can
    // be read, the value is the better answer and the flag is dropped.
    const [filled, setFilled] = useState({});

    const sync = useCallback(() => {
        const next = {};
        let sawAny = false;

        for (const f of latest.current) {
            const el = f.ref && f.ref.current;
            if (!el) continue;
            sawAny = true;

            const value = typeof el.value === "string" ? el.value : "";

            if (value) {
                // Readable, so the value is the truth and the flag is noise.
                if (value !== f.value) f.set(value);
                next[f.name] = false;
            } else {
                // Empty to us. Either genuinely empty, or filled and sealed.
                next[f.name] = isAutofilled(el);
            }
        }

        if (!sawAny) return;
        setFilled((prev) => {
            const merged = { ...prev, ...next };
            const same = Object.keys(merged).every((k) => Boolean(merged[k]) === Boolean(prev[k]))
                && Object.keys(prev).every((k) => Boolean(merged[k]) === Boolean(prev[k]));
            return same ? prev : merged;
        });
    }, []);

    // Forget every flag. Used at submit time, once the real values have been
    // read: from then on the values are the truth and a stale flag could
    // keep a button live over a field that turned out to be empty.
    const clear = useCallback(() => {
        setFilled((prev) => (Object.keys(prev).length ? {} : prev));
    }, []);

    useEffect(() => {
        const timers = [0, 80, 250, 600, 1200].map((ms) => setTimeout(sync, ms));

        const nodes = latest.current.map((f) => f.ref && f.ref.current).filter(Boolean);

        // An input event is a reason to LOOK AGAIN, never a reason to
        // assume the field is now empty.
        //
        // Chrome fires one a few seconds after it fills, carrying the real
        // value, and re-seals the field about five milliseconds later. An
        // earlier version of this treated that event as "the person is
        // editing, forget the fill", dropped the flag, and the button that
        // had gone live at 685ms went grey again at 4.4 seconds. Which is
        // the bug, with extra steps.
        //
        // sync asks the right question instead: readable value wins, and
        // if there is nothing to read the pseudo-class decides. So a
        // person emptying the box still turns the button grey, and Chrome
        // talking to itself does not.
        nodes.forEach((el) => {
            el.addEventListener("animationstart", sync);
            el.addEventListener("input", sync);
        });
        document.addEventListener("pointerdown", sync, { capture: true });

        return () => {
            timers.forEach(clearTimeout);
            nodes.forEach((el) => {
                el.removeEventListener("animationstart", sync);
                el.removeEventListener("input", sync);
            });
            document.removeEventListener("pointerdown", sync, { capture: true });
        };
    }, [sync]);

    return { filled, clear, recheck: sync };
}
