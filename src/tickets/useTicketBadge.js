// The number on the Tickets rail entry: tasks still In progress that are
// mine to do. Mine means I own it or I am working on it. A task I assigned
// to somebody else is on their list, not on mine, and a badge that counted
// it would be a number about somebody else's day.
//
// PART 1 HAS NO SOCKET EVENTS FOR TASKS, so this asks the server rather
// than being told. Part 2 brings the notices and this hook learns to listen
// instead; until then it refreshes on three things, in order of how often
// they actually happen:
//
//   1. The page saying something changed, through a plain window event.
//      Assigning a task fires it, so the badge moves the moment you press
//      Create rather than up to a minute later.
//   2. Coming back to the tab, because a task may have moved while you were
//      away and a stale number is worse than no number.
//   3. A minute's tick, which is also what turns a task overdue on the
//      badge at the same instant it turns red on the list.
//
// The count is capped by the route's own fence, so it can never be larger
// than the list the person is allowed to open.

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

// Named so the page and the hook cannot drift apart.
export const TICKETS_CHANGED = "dz-tickets-changed";

export function ticketsChanged() {
    window.dispatchEvent(new Event(TICKETS_CHANGED));
}

const EVERY = 60 * 1000;

export default function useTicketBadge({ enabled }) {
    const [state, setState] = useState({ mine: 0, overdue: 0 });
    // So a slow answer that arrives after the component has gone, or after a
    // faster later one, cannot write over what is on screen.
    const alive = useRef(true);
    const seq = useRef(0);

    const read = useCallback(async () => {
        if (!enabled) return;
        const mine = ++seq.current;
        try {
            const data = await api.get("/api/v1/tickets/badge");
            if (!alive.current || mine !== seq.current) return;
            setState({
                mine: Number(data && data.mine) || 0,
                overdue: Number(data && data.overdue) || 0,
            });
        } catch {
            // A badge is not worth a message on the screen. The number stays
            // where it was and the next tick tries again.
        }
    }, [enabled]);

    useEffect(() => {
        alive.current = true;
        if (!enabled) {
            setState({ mine: 0, overdue: 0 });
            return undefined;
        }

        read();
        const timer = setInterval(read, EVERY);
        const onBack = () => { if (!document.hidden) read(); };
        window.addEventListener(TICKETS_CHANGED, read);
        document.addEventListener("visibilitychange", onBack);

        return () => {
            alive.current = false;
            clearInterval(timer);
            window.removeEventListener(TICKETS_CHANGED, read);
            document.removeEventListener("visibilitychange", onBack);
        };
    }, [enabled, read]);

    return state;
}
