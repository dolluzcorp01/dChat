// ============================================================================
//  THE TWO PEOPLE'S SIDE OF A PRIVATE CHAT REVIEW.
//
//  An admin can ask to read a one to one chat for an open escalation. The
//  two people in that chat have to be told, and have to be able to say no,
//  and until now they were told nothing at all: the request went into the
//  database and the first either of them knew about it was never.
//
//  This hook is what both of their screens read. One call for everything,
//  because the toast at the shell and the banner inside the chat are the
//  same fact shown twice and must never disagree.
//
//  WHAT IT NEVER CARRIES: the admin's reason. The server does not send it
//  to these two and this hook could not show it if it wanted to. They are
//  told who asked and which escalation, which is what they are owed.
//
//  THE SERVER IS THE TRUTH. Every socket event makes this ask again rather
//  than patching the list in place, for the same reason the escalation
//  badge does: a screen that counts its own events drifts the first time
//  one is missed on a reconnect, and a screen that is quietly wrong about
//  who is reading your messages is worse than one that is a second late.
// ============================================================================

import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getSocket } from "../realtime";

const EVENTS = [
    "dm_review:requested",
    "dm_review:answered",
    "dm_review:opened",
    "dm_review:closed",
    // An escalation moving decides whether there is anything to ask at
    // all: resolving or withdrawing one ends its review, and reopening
    // one brings the question back. Without this the band only caught up
    // at the next heartbeat.
    "escalation:updated",
];

export default function useReviews({ enabled = true } = {}) {
    const [reviews, setReviews] = useState([]);
    const [busy, setBusy] = useState(0);        // the request id being answered
    const [trouble, setTrouble] = useState("");

    const load = useCallback(async () => {
        try {
            const answer = await api.get("/api/v1/reviews");
            setReviews(Array.isArray(answer.reviews) ? answer.reviews : []);
        } catch (e) {
            // Nothing is said on screen. This runs on every page for every
            // person, and almost nobody ever has a review waiting; an error
            // bar about a feature they have never heard of is noise.
            setReviews([]);
        }
    }, []);

    useEffect(() => {
        if (!enabled) { setReviews([]); return; }
        load();
    }, [enabled, load]);

    useEffect(() => {
        if (!enabled) return undefined;
        const socket = getSocket();
        if (!socket) return undefined;
        const again = () => load();
        EVENTS.forEach((name) => socket.on(name, again));
        return () => EVENTS.forEach((name) => socket.off(name, again));
    }, [enabled, load]);

    // SOMEBODY WHO WAS NOT THERE WHEN IT WAS ASKED. A socket event only
    // reaches a tab that was connected at the time, so a person whose
    // laptop was shut, whose connection dropped, or who had dChat open
    // from before the request existed would never be told at all. Asking
    // again whenever the tab comes back to life covers all three, and it
    // is one cheap read.
    useEffect(() => {
        if (!enabled) return undefined;
        const again = () => { if (!document.hidden) load(); };
        document.addEventListener("visibilitychange", again);
        window.addEventListener("focus", again);
        window.addEventListener("online", again);
        return () => {
            document.removeEventListener("visibilitychange", again);
            window.removeEventListener("focus", again);
            window.removeEventListener("online", again);
        };
    }, [enabled, load]);

    // And a quiet heartbeat, because a question about somebody reading
    // your messages is not one to find out about an hour late. Two
    // minutes, only while nothing is open.
    useEffect(() => {
        if (!enabled) return undefined;
        const timer = setInterval(() => { if (!document.hidden) load(); }, 120000);
        return () => clearInterval(timer);
    }, [enabled, load]);

    // A session closes itself after its time is up. The sweeper on the
    // server says so over the socket, but a tab that was asleep through it
    // would keep the banner, so the open ones are also re checked on a slow
    // timer. Only while something is actually open.
    const anyOpen = reviews.some((r) => r.open_now);
    useEffect(() => {
        if (!enabled || !anyOpen) return undefined;
        const timer = setInterval(load, 30000);
        return () => clearInterval(timer);
    }, [enabled, anyOpen, load]);

    const answer = useCallback(async (requestId, choice) => {
        setBusy(Number(requestId));
        setTrouble("");
        try {
            await api.post(`/api/v1/reviews/${requestId}/answer`, { answer: choice });
            await load();
            return true;
        } catch (e) {
            setTrouble(e.message || "That could not be sent. Try again.");
            await load();
            return false;
        } finally {
            setBusy(0);
        }
    }, [load]);

    // Waiting on me, and still worth answering.
    const waiting = reviews.filter(
        (r) => !r.my_answer && !r.open_now && !r.settled
    );
    // Being read right now, so the chat can say so while it lasts.
    const openNow = reviews.filter((r) => r.open_now);

    const forConversation = useCallback((conversationId) => {
        const id = Number(conversationId);
        return reviews.filter((r) => Number(r.conversation_id) === id && !r.settled);
    }, [reviews]);

    return { reviews, waiting, openNow, forConversation, answer, busy, trouble, reload: load };
}
