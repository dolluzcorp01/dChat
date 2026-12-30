// ============================================================================
//  ASK AGAIN WHEN SOMEBODY COMES BACK TO THE SCREEN.
//
//  THE BRACES, NOT THE BELT. Live events are the belt: the server tells a
//  browser the moment something it may see has changed. This is what
//  catches the ones that never arrived, and there are plenty of ways for
//  that to happen: the laptop was asleep, the socket had dropped and not
//  yet reconnected, a phone put the tab to sleep to save battery, or a
//  change was made while the browser was between reconnects.
//
//  Without this the answer to all of those is "reload the page", which is
//  the thing this round exists to stop people having to do.
//
//  THROTTLED, BECAUSE FOCUS IS NOISY. Alt-tabbing between two windows
//  fires this on every switch, and a chat list re-read per keystroke of
//  window juggling is a self inflicted denial of service. One call per
//  interval at most, and the first one goes straight through so coming
//  back after an hour is instant.
//
//  IT NEVER RUNS WHILE THE TAB IS HIDDEN. A background tab that keeps
//  polling is a background tab draining a battery for nothing.
// ============================================================================

import { useEffect, useRef } from "react";

import { getSocket } from "../realtime";

// Long enough that flicking between windows costs nothing, short enough
// that coming back to a stale screen is over before anybody reads a row.
export const REFETCH_EVERY_MS = 10000;

export default function useRefetchOnFocus(refetch, everyMs = REFETCH_EVERY_MS) {
    // Kept in a ref so the listeners are installed once and still call
    // the newest version. Re-installing them on every render would mean
    // adding and removing a window listener several times a second.
    const latest = useRef(refetch);
    latest.current = refetch;

    const lastRun = useRef(0);

    useEffect(() => {
        let stopped = false;

        const run = (why) => {
            if (stopped) return;
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            const now = Date.now();
            if (now - lastRun.current < everyMs) return;
            lastRun.current = now;
            try {
                const out = latest.current && latest.current(why);
                // A refetch that throws must not take the listener with
                // it, or the screen stops catching up for the rest of the
                // session and nothing says why.
                if (out && typeof out.catch === "function") out.catch(() => {});
            } catch (e) {
                // Same reasoning.
            }
        };

        const onFocus = () => run("focus");
        const onVisible = () => {
            if (document.visibilityState === "visible") run("visible");
        };
        // A reconnect is the strongest signal of all: whatever happened
        // while the socket was down was never sent to this browser.
        const onConnect = () => {
            lastRun.current = 0;
            run("reconnect");
        };

        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisible);

        const socket = typeof getSocket === "function" ? getSocket() : null;
        if (socket && typeof socket.on === "function") socket.on("connect", onConnect);

        return () => {
            stopped = true;
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onVisible);
            if (socket && typeof socket.off === "function") socket.off("connect", onConnect);
        };
    }, [everyMs]);
}
