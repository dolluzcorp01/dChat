// ============================================================================
//  THE ESCALATION ALERT. Three ways of saying the same number.
//
//  An escalation that nobody notices is the one failure this whole app
//  exists to prevent, and until now the only way to find out about one was
//  to be looking at the Escalations page when it arrived. The email goes
//  out, but somebody with dChat open in a tab is exactly the person who
//  will not check their email.
//
//  So: a count on the rail icon, a toast when one arrives, and the count in
//  the browser tab title for the person who has dChat in a background tab.
//  All three are the same number, from the same place.
//
//  THE COUNT IS THE SERVER'S. The socket event is a nudge to ask again, not
//  a figure to add one to. A tab that counted its own events would drift
//  the first time one was missed during a reconnect, and a figure on a rail
//  that is quietly wrong is worse than no figure.
//
//  WHAT IS IN A TOAST: the reference and a link. Not the title. The title
//  is typed by a person and may carry a patient detail, and a toast pops up
//  over whatever is on screen in whatever room that screen is in. The same
//  rule as the email, for the same reason.
// ============================================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getSocket } from "../realtime";
import { setTabCount } from "../utils/tabTitle";

// How many toasts may stack before the oldest is dropped. Three is the most
// that fits above the fold without covering the thing somebody is reading.
const MAX_TOASTS = 3;
// Long enough to read a reference and reach for the link, short enough not
// to sit over a chat. Urgent ones stay until they are dismissed.
const TOAST_MS = 9000;

export default function useEscalationAlerts({ enabled, viewerKey }) {
    const [open, setOpen] = useState(0);
    const [toasts, setToasts] = useState([]);
    const seen = useRef(new Set());

    const count = useCallback(async () => {
        try {
            const answer = await api.get("/api/v1/escalations?status=open");
            setOpen(Number((answer.counts || {}).open) || 0);
        } catch (e) {
            // A rail without a badge. Nothing is said to the person, because
            // "could not count your escalations" is noise on a screen they
            // did not ask this question on.
        }
    }, []);

    useEffect(() => {
        if (!enabled) { setOpen(0); return; }
        count();
    }, [enabled, count]);

    useEffect(() => {
        if (!enabled) return undefined;
        const socket = getSocket();
        if (!socket) return undefined;

        const arrived = (payload) => {
            count();
            if (!payload || !payload.reference) return;
            // Not at the person who just raised it. They are looking at the
            // screen that already told them.
            if (payload.raised_by_key && payload.raised_by_key === viewerKey) return;
            // Once per escalation per session, however many sockets or
            // reconnects deliver it.
            if (seen.current.has(payload.escalation_id)) return;
            seen.current.add(payload.escalation_id);

            setToasts((prev) => [
                ...prev.slice(-(MAX_TOASTS - 1)),
                {
                    id: payload.escalation_id,
                    reference: payload.reference,
                    urgent: payload.urgency === "urgent",
                },
            ]);
        };

        const moved = () => count();

        socket.on("escalation:new", arrived);
        socket.on("escalation:updated", moved);
        return () => {
            socket.off("escalation:new", arrived);
            socket.off("escalation:updated", moved);
        };
    }, [enabled, viewerKey, count]);

    // Each toast takes itself away. An urgent one does not: somebody should
    // have to look at it to make it go.
    useEffect(() => {
        const ordinary = toasts.filter((t) => !t.urgent);
        if (!ordinary.length) return undefined;
        const timers = ordinary.map((t) => setTimeout(
            () => setToasts((prev) => prev.filter((x) => x.id !== t.id)),
            TOAST_MS
        ));
        return () => timers.forEach(clearTimeout);
    }, [toasts]);

    // The tab title, for dChat in a background tab. Reported under a name
    // rather than written straight to document.title, because the unread
    // chats count wants to be in the same title and whichever of the two
    // wrote last used to win. Reporting nothing on the way out, so a stray
    // "(2)" cannot outlive the thing it was counting.
    useEffect(() => {
        setTabCount("escalations", enabled ? open : 0);
        return () => setTabCount("escalations", 0);
    }, [enabled, open]);

    const dismiss = useCallback(
        (id) => setToasts((prev) => prev.filter((t) => t.id !== id)),
        []
    );

    return { open, toasts, dismiss, recount: count };
}
