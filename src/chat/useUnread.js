// ============================================================================
//  THE UNREAD COUNT, ON THE RAIL AND IN THE TAB TITLE.
//
//  A chat row has always shown its own unread count, but the Chats icon in
//  the rail showed nothing, so somebody on the Escalations page had no way
//  of knowing a message had arrived. The escalations badge had this and the
//  chats badge did not, which made the rail look like it was telling you
//  everything when it was telling you half.
//
//  THE NUMBER IS THE SERVER'S, like the escalation badge. A socket event is
//  a nudge to ask again, never a figure to add one to: a tab that counted
//  its own events drifts the first time one is missed during a reconnect,
//  and a quietly wrong number on a rail is worse than no number.
//
//  WHAT IT COUNTS: chats holding something unread, not messages. "3" on the
//  icon means three conversations want you, which is the thing somebody
//  decides what to do about. The message total goes in the tab title.
// ============================================================================

import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getSocket } from "../realtime";

// A floor under how often the count is asked for, so a burst of twenty
// messages in a busy room is one question and not twenty.
const SETTLE_MS = 250;
// A slow heartbeat, for a tab that was asleep or missed an event.
const POLL_MS = 60000;

// Chats tells the rail it has just marked a room read, because that happens
// in one component and the badge lives in another, with no socket event of
// the reader's own in between.
export const UNREAD_CHANGED = "dchat:unread-changed";

export function unreadChanged() {
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(UNREAD_CHANGED));
    }
}

export default function useUnread({ enabled }) {
    const [chats, setChats] = useState(0);
    const [messages, setMessages] = useState(0);

    const count = useCallback(async () => {
        try {
            const answer = await api.get("/api/v1/conversations/unread");
            setChats(Number(answer.chats) || 0);
            setMessages(Number(answer.messages) || 0);
        } catch (e) {
            // No badge, and nothing said: this is a question the person did
            // not ask, on whatever page they happen to be reading.
        }
    }, []);

    useEffect(() => {
        if (!enabled) { setChats(0); setMessages(0); return; }
        count();
    }, [enabled, count]);

    useEffect(() => {
        if (!enabled) return undefined;

        let timer = null;
        const soon = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(count, SETTLE_MS);
        };

        const socket = typeof getSocket === "function" ? getSocket() : null;
        const events = [
            "message:new",
            "message:deleted",
            "conversation:read",
            "conversation:new",
            "conversation:updated",
        ];
        if (socket && typeof socket.on === "function") {
            events.forEach((name) => socket.on(name, soon));
        }

        // The reader's own tab, which gets no socket event when it marks a
        // room read, and a tab coming back to the front after being asleep.
        const awake = () => { if (!document.hidden) count(); };
        window.addEventListener(UNREAD_CHANGED, soon);
        window.addEventListener("focus", awake);
        document.addEventListener("visibilitychange", awake);
        const beat = setInterval(awake, POLL_MS);

        return () => {
            if (timer) clearTimeout(timer);
            if (socket && typeof socket.off === "function") {
                events.forEach((name) => socket.off(name, soon));
            }
            window.removeEventListener(UNREAD_CHANGED, soon);
            window.removeEventListener("focus", awake);
            document.removeEventListener("visibilitychange", awake);
            clearInterval(beat);
        };
    }, [enabled, count]);

    return { chats, messages, recount: count };
}
