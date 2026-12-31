// ============================================================================
//  THE MESSAGES THEMSELVES.
//
//  ABOUT dangerouslySetInnerHTML, WHICH IS HERE AND IS DELIBERATE.
//  body_html is not somebody's markup. The server refuses HTML outright: it
//  escapes the text and then writes the tags itself, and the test for it
//  asserts not "no script tag" but that no tag or attribute appears which the
//  renderer does not write. So this string has exactly one author, and it is
//  us.
//
//  The alternative was a second renderer here, turning body_text into React
//  elements. That removes this line and adds a far worse problem: two
//  renderers that must agree forever, where the browser's copy is the one
//  nobody tests against the injection payloads. One author and one test beats
//  two renderers.
//
//  DATE DIVIDERS AND GROUPING, from the F1 screens: a divider when the day
//  changes, and consecutive messages from the same person within a few
//  minutes share one header. The unread divider is drawn once, where the
//  reader left off.
//
//  A DELETED MESSAGE KEEPS ITS PLACE. The server returns the row with no
//  body, so the tombstone can be drawn and the thread keeps its shape.
//
//  "SEEN BY N" IS ON YOUR OWN MESSAGES ONLY, as the F1 screen draws it, and
//  the server sends it for no others. It counts the people whose read
//  pointer has passed this message, which is a real count and not an
//  optimistic one: it moves when somebody actually opens the conversation.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    FiCornerUpLeft, FiEdit2, FiTrash2, FiSmile, FiMoreHorizontal,
    FiMapPin, FiBookmark,
} from "react-icons/fi";

import Attachment from "./Attachment";
import VoiceNote from "./VoiceNote";
import TicketCard from "./TicketCard";
import { clock, dayLong } from "../utils/when";
import { watermarkStyle } from "./watermark";
import { useSession } from "../session";

const QUICK = ["✅", "\u{1F44D}", "\u{1F64F}", "\u{1F440}"];

// How long the toolbar waits before it hides after the pointer leaves.
// Short enough that it is gone by the time you have looked away, long
// enough to cross two pixels of air and to come back from an overshoot.
const TOOLS_LINGER_MS = 300;
// AND HOW LONG THE POINTER HAS TO STAY before it appears. Reading a long
// conversation means the pointer crosses a dozen messages on its way
// somewhere, and a bar that flashed up on each of them turned reading
// into a light show. A second of stillness says "I mean this message".
// A right click and the three-dot button do not wait: those are asked
// for, not passed over.
const TOOLS_DWELL_MS = 1000;
// A press this long on a touch screen means "I want to do something to
// this message", the same as everywhere else on a phone.
const LONG_PRESS_MS = 450;
// How far a finger may wander during that press and still count as held.
const PRESS_SLOP = 10;

const sameDay = (a, b) =>
    a && b && new Date(a).toDateString() === new Date(b).toDateString();

function dayLabel(when) {
    const date = new Date(when);
    const today = new Date();
    const yesterday = new Date(Date.now() - 86400000);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return dayLong(when);
}

// EVERY TIME IN dChat COMES FROM ONE PLACE. toLocaleTimeString with no
// locale follows the browser, so the same message read "01:17 pm" in one
// and "01:17 PM" in another, and neither matched the exports. The shared
// formatter is en-GB and 24 hour, like the rest of the suite.
const clockOf = (when) => clock(when);

// A BOX YOU TYPE IN IS NOT PART OF THE SHIELD.
//
// The scroller refuses copy, cut and the browser's right click menu, so
// that a conversation cannot be lifted out of dChat whole and so that
// Save image as is never offered. A field somebody is typing in is the
// opposite case: their own words, not yet sent, and they must be able to
// cut a line, paste it back and right click a red underlined word to see
// what the browser suggests instead.
//
// Nothing of this kind sits in the scroller today, but the moment one
// does it would arrive silently broken, and "right click does nothing"
// is a bug nobody reports because it looks like the app being careful.
function inABox(e) {
    const el = e.target;
    if (!el || !el.closest) return false;
    return Boolean(el.closest("input, textarea, [contenteditable='true']"));
}

export default function MessageList({
    messages,
    people,
    viewerKey,
    canPost,
    isDm,
    lastReadId,
    onReply,
    onEdit,
    onDelete,
    onReact,
    onPin,
    onSave,
    // Who has played each voice note on this page, keyed by attachment id,
    // and the way to say that somebody just has. Held by the screen rather
    // than by each bubble so a tick arriving over the socket reaches the
    // bubble it belongs to.
    played,
    onPlayed,
    onLoadOlder,
    hasOlder,
    loading,
    isThread,
    highlightId,
}) {
    // R6, THE THREE WEB DETERRENTS, all on this one element.
    //
    //   - the watermark, carrying the name and id of whoever is looking
    //   - the blur, when this window is not the one being used
    //   - no copy and no right click over the messages
    //
    // They are worth what they are worth and no more: a phone camera and
    // the developer tools go straight through all three. See
    // chat/watermark.js, which says so at length. Real capture blocking
    // needs the operating system and belongs to the apps.
    //
    // COPY IS BLOCKED FOR EVERYBODY, staff and clients alike, which is
    // sir's answer 5. It costs something real: nobody can copy a
    // reference number out of a message either. The box you type in is
    // NOT covered, so a draft is still yours to copy.
    const { viewer, messageEditWindowHours } = useSession();
    const shield = watermarkStyle(viewer);

    // ── HOW LONG A MESSAGE MAY BE EDITED FOR ────────────────────
    //
    // R3b, BIG 3, item 4. The edit route has always refused a message older
    // than this window; the screen did not know about it, so Edit was
    // offered on every message of your own, the box opened, you typed, and
    // Save said no. The button is now simply absent once the window has
    // passed - in the hover bar, in the three-dot menu and in the right
    // click menu, all three of which read this one function.
    //
    // NO ALERT AND NO DISABLED BUTTON. CLAUDE.md asks that a disabled button
    // says what is missing, and nothing is missing here: the time has gone.
    // A greyed-out Edit on a message from last week is a button explaining a
    // rule nobody needs explained.
    //
    // 0 HOURS MEANS EDITING IS OFF, which is what the setting means to the
    // server, so it is honoured here rather than read as "no limit".
    const canEditNow = useCallback((message) => {
        const hours = Number(messageEditWindowHours);
        if (!Number.isFinite(hours) || hours <= 0) return false;
        if (!message || !message.created_time) return false;
        // A message still on its way has no server time to measure, and it
        // is going to be the newest thing in the room anyway.
        if (message.pending) return true;
        const age = Date.now() - new Date(message.created_time).getTime();
        return age <= hours * 60 * 60 * 1000;
    }, [messageEditWindowHours]);

    // ── dChat's OWN MESSAGE MENU ────────────────────────────
    //
    // R3b, BIG 3, items 2 and 3. The three-dot button on the hover bar used
    // to be a decoration: a span with an icon in it and nothing behind it.
    // It opens this. So does a RIGHT CLICK on the bubble, which until now
    // did nothing at all except cancel the browser's own menu.
    //
    // ONE MENU, TWO WAYS IN, and that is the point: the three-dot and the
    // right click show the same list, so there is nothing to discover twice.
    //
    // NO COPY IN IT. Copying is blocked over the messages for everybody,
    // which is R6 and sir's answer 5, and a Copy item in the app's own menu
    // would be the one place that rule was quietly lifted.
    //
    // { id, at: { x, y } } or null. The position is where the pointer was,
    // because a menu that opens somewhere else is a menu you have to go and
    // find.
    const [menu, setMenu] = useState(null);

    const endRef = useRef(null);
    const scrollRef = useRef(null);
    const lastId = messages.length ? messages[messages.length - 1].message_id : null;

    // Stay at the bottom when something new arrives, but only if the reader
    // was already there. Yanking somebody back down while they are reading
    // history is the single most irritating thing a chat app can do.
    const wasAtBottom = useRef(true);
    useEffect(() => {
        const box = scrollRef.current;
        if (!box) return;
        if (wasAtBottom.current && endRef.current) {
            endRef.current.scrollIntoView({ block: "end" });
        }
    }, [lastId, messages.length]);

    // A message somebody arrived at from a search result. Brought into view
    // and left in the MIDDLE of the window rather than at the top, because a
    // hit with nothing above it reads as the start of the conversation.
    useEffect(() => {
        if (!highlightId) return;
        const node = document.getElementById(`message-${highlightId}`);
        if (!node) return;
        wasAtBottom.current = false;
        node.scrollIntoView({ block: "center" });
    }, [highlightId, messages.length]);

    function onScroll(e) {
        const box = e.currentTarget;
        wasAtBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        if (box.scrollTop < 60 && hasOlder && !loading) onLoadOlder();
    }

    const nameOf = useMemo(
        () => (message) => {
            // dChat itself wrote it. "ESC-003 resolved: ..." signed "Former
            // member" is what the chat showed before this line existed, and
            // it reads like the message came from somebody who has left
            // rather than from the app.
            if (message.sender.kind === "system" || message.kind === "system") return "dChat";

            const person = people.get(message.sender.key);
            if (person) return person.name;
            if (message.sender.key === viewerKey) return "You";
            // Somebody who has left the team is no longer in the member list.
            // Their messages stay, so they need a name rather than a blank.
            return "Former member";
        },
        [people, viewerKey]
    );

    // ── THE HOVER TOOLBAR ────────────────────────────────────────────────
    // It used to be pure CSS: hidden, shown on :hover. The bar sits ABOVE
    // the bubble with two pixels of air between them, and those two pixels
    // were enough to lose the hover on the way to it, so the bar you were
    // reaching for vanished as you reached. Reacting to a message was a
    // knack rather than a click.
    //
    // Three nets now. A bridge in the CSS covers the gap so the pointer
    // never crosses dead ground. A delay of about a third of a second
    // before it hides covers a pointer that leaves and comes straight
    // back, and a hand that overshoots. And it stays open while anything
    // inside it has focus, so it cannot disappear out from under the
    // keyboard.
    const [openTools, setOpenTools] = useState(null);
    const hideTimer = useRef(null);
    const showTimer = useRef(null);
    const pressTimer = useRef(null);
    // The open menu itself, so a press inside it is told apart from a
    // press somewhere else on the page.
    const menuRef = useRef(null);

    const showTools = useCallback((id) => {
        if (showTimer.current) {
            clearTimeout(showTimer.current);
            showTimer.current = null;
        }
        if (hideTimer.current) {
            clearTimeout(hideTimer.current);
            hideTimer.current = null;
        }
        setOpenTools(id);
    }, []);

    // The waiting version, for a pointer that is only passing through.
    // Whatever was counting down for another message is dropped, so
    // sweeping across five bubbles starts the clock once, on the last.
    const showToolsAfterDwell = useCallback((id) => {
        if (showTimer.current) clearTimeout(showTimer.current);
        showTimer.current = setTimeout(() => {
            showTimer.current = null;
            showTools(id);
        }, TOOLS_DWELL_MS);
    }, [showTools]);

    const hideToolsSoon = useCallback(() => {
        if (showTimer.current) {
            clearTimeout(showTimer.current);
            showTimer.current = null;
        }
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(() => {
            hideTimer.current = null;
            setOpenTools(null);
        }, TOOLS_LINGER_MS);
    }, []);

    // On a phone there is no hover at all. A long press is the gesture
    // everybody already uses to react to a message, so it does the same
    // here: hold a bubble and the bar appears, with the one-press emoji
    // the touch layout otherwise hides.
    const pressFrom = useRef(null);

    const startPress = useCallback((id, e) => {
        if (e && e.pointerType === "mouse") return;
        pressFrom.current = e ? { x: e.clientX, y: e.clientY } : null;
        if (pressTimer.current) clearTimeout(pressTimer.current);
        pressTimer.current = setTimeout(() => {
            pressTimer.current = null;
            showTools(id);
        }, LONG_PRESS_MS);
    }, [showTools]);

    const cancelPress = useCallback(() => {
        if (pressTimer.current) {
            clearTimeout(pressTimer.current);
            pressTimer.current = null;
        }
        pressFrom.current = null;
    }, []);

    // A finger is never still. Only a real move cancels the press, so a
    // held thumb that wobbles two pixels still opens the bar, while a
    // scroll of the list does not.
    const movePress = useCallback((e) => {
        const from = pressFrom.current;
        if (!from || !pressTimer.current) return;
        const far = Math.abs(e.clientX - from.x) > PRESS_SLOP || Math.abs(e.clientY - from.y) > PRESS_SLOP;
        if (far) cancelPress();
    }, [cancelPress]);

    // Nothing left running after the list goes away.
    useEffect(() => () => {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        if (showTimer.current) clearTimeout(showTimer.current);
        if (pressTimer.current) clearTimeout(pressTimer.current);
    }, []);

    // Escape puts the bar away, which is what Escape does everywhere else
    // in this app, and it is the only way out for somebody on a phone who
    // opened it by accident. The menu goes first if one is open, so one
    // press closes one thing.
    const onToolsKeyDown = useCallback((e) => {
        if (e.key === "Escape") {
            if (menu) { setMenu(null); return; }
            if (hideTimer.current) clearTimeout(hideTimer.current);
            setOpenTools(null);
        }
    }, [menu]);

    // A click anywhere else closes the menu, and so does Escape from
    // wherever the focus is. Listened for on the document rather than on a
    // backdrop element, because a backdrop over the messages would be a
    // second thing swallowing clicks and would have to be undone for the
    // scroll wheel.
    useEffect(() => {
        if (!menu) return undefined;
        const shut = () => setMenu(null);
        // A press ON the menu is the person using it, not leaving it, so it
        // must not close it: "More" opens the facts about the message in
        // place, and a closing press would shut the menu the same instant.
        const shutIfOutside = (e) => {
            const box = menuRef.current;
            if (box && e.target instanceof Node && box.contains(e.target)) return;
            setMenu(null);
        };
        const onKey = (e) => { if (e.key === "Escape") setMenu(null); };
        // capture: true, so a click on something that stops propagation
        // still closes it.
        document.addEventListener("mousedown", shutIfOutside, true);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", shut);
        // Scrolling the list under an open menu would leave it pointing at
        // a different message, so it closes.
        const box = scrollRef.current;
        if (box) box.addEventListener("scroll", shut);
        return () => {
            document.removeEventListener("mousedown", shutIfOutside, true);
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", shut);
            if (box) box.removeEventListener("scroll", shut);
        };
    }, [menu]);

    // Where a menu opens. Kept inside the window: a right click near the
    // bottom of the screen would otherwise open a menu below the fold, and
    // a menu you have to scroll to is a menu that is not there.
    const openMenuAt = useCallback((id, e) => {
        const width = 232;
        const height = 268;
        const x = Math.min(Math.max(8, e.clientX), Math.max(8, window.innerWidth - width - 8));
        const y = Math.min(Math.max(8, e.clientY), Math.max(8, window.innerHeight - height - 8));
        setMenu({ id, at: { x, y } });
    }, []);

    // The unread divider goes above the first message the reader has not
    // seen, and only when there is something above it: a divider at the very
    // top of a conversation somebody has never opened says nothing.
    const firstUnreadId = useMemo(() => {
        if (!lastReadId) return null;
        const after = messages.find(
            (m) => m.message_id > lastReadId && m.sender.key !== viewerKey
        );
        return after && messages[0] && after.message_id !== messages[0].message_id
            ? after.message_id
            : null;
    }, [messages, lastReadId, viewerKey]);

    return (
        <div
            className="dz-messages dz-shield"
            ref={scrollRef}
            onScroll={onScroll}
            style={shield}
            onCopy={(e) => { if (!inABox(e)) e.preventDefault(); }}
            onCut={(e) => { if (!inABox(e)) e.preventDefault(); }}
            onContextMenu={(e) => { if (!inABox(e)) e.preventDefault(); }}
        >
            {/* Said out loud rather than left as a blank grey panel,
                because a screen that has simply stopped working looks
                exactly the same. */}
            <p className="dz-away-note" aria-hidden="true">
                Hidden while dChat is not the window you are using.
            </p>
            {hasOlder && (
                <div className="dz-messages-older">
                    <button type="button" className="dz-linkish" onClick={onLoadOlder} disabled={loading}>
                        {loading ? "Loading" : "Load earlier messages"}
                    </button>
                </div>
            )}

            {messages.length === 0 && !loading && (
                <p className="dz-messages-empty">
                    {isThread
                        ? "No replies yet."
                        : canPost
                            ? "No messages yet. Say something."
                            : "No messages yet."}
                </p>
            )}

            {messages.map((message, index) => {
                const previous = messages[index - 1];
                const newDay = !previous || !sameDay(previous.created_time, message.created_time);
                const grouped =
                    previous &&
                    !newDay &&
                    previous.sender.key === message.sender.key &&
                    previous.sender.kind !== "system" &&
                    message.sender.kind !== "system" &&
                    !previous.deleted &&
                    !message.deleted &&
                    new Date(message.created_time) - new Date(previous.created_time) < 5 * 60 * 1000;

                const mine = message.sender.key === viewerKey;

                return (
                    <React.Fragment key={message.message_id}>
                        {/* No date divider inside a thread. A thread is a
                            handful of replies to one message, and the frozen
                            panel has none: a "Today" pill at the top of four
                            lines is a label for nothing. */}
                        {newDay && !isThread && (
                            <div className="dz-day" role="separator">
                                <span>{dayLabel(message.created_time)}</span>
                            </div>
                        )}

                        {firstUnreadId === message.message_id && (
                            <div className="dz-unread-line" role="separator">
                                <span>New</span>
                            </div>
                        )}

                        <article
                            className={
                                "dz-message" +
                                (grouped ? " is-grouped" : "") +
                                (mine ? " is-mine" : "") +
                                (message.mentions_me ? " has-mention" : "") +
                                (highlightId === message.message_id ? " is-found" : "") +
                                (message.sender.kind === "system" || message.kind === "system"
                                    ? " is-system" : "")
                                + (openTools === message.message_id ? " is-tools-open" : "")
                            }
                            id={`message-${message.message_id}`}
                            /* Focusable, so the toolbar can be reached with
                               a keyboard: Tab to a message, Tab again into
                               reply, react, edit or delete. Without this
                               the whole bar was mouse-only, because a
                               button inside a hidden bar cannot be
                               focused into existence. */
                            tabIndex={message.deleted ? undefined : 0}
                            /* THE HOVER MOVED OFF THE ROW AND ONTO THE
                               BUBBLE, which is R3b BIG 3 item 1. It used to
                               be onMouseEnter on this element: the row is
                               the full width of the message area, so moving
                               the pointer anywhere on that line - the empty
                               space beside a short message, the name, the
                               time - popped the toolbar of a message you
                               were not pointing at. The handlers are on
                               .dz-message-main below, which is exactly the
                               bubble and the bar above it. */
                            onFocus={() => showTools(message.message_id)}
                            onBlur={(e) => {
                                // Only when focus has actually left this
                                // message. Moving from the bubble into its
                                // own toolbar is not leaving.
                                if (!e.currentTarget.contains(e.relatedTarget)) hideToolsSoon();
                            }}
                            onPointerDown={(e) => startPress(message.message_id, e)}
                            onPointerUp={cancelPress}
                            onPointerCancel={cancelPress}
                            onPointerMove={movePress}
                            onKeyDown={onToolsKeyDown}
                        >
                            {/* YOUR OWN MESSAGES CARRY NO NAME. The frozen
                                screen puts the name and the time above
                                somebody else's bubble and nothing above
                                yours: the time and the read count live
                                inside your own bubble instead. A line
                                saying "You" over every message you send is
                                a line nobody reads. */}
                            {!grouped && !mine && (
                                <div className="dz-message-head">
                                    <span className="dz-message-who">{nameOf(message)}</span>
                                    <span className="dz-message-dash" aria-hidden="true">-</span>
                                    <time className="dz-message-when" dateTime={message.created_time}>
                                        {clockOf(message.created_time)}
                                    </time>
                                </div>
                            )}

                            <div
                                className="dz-message-main"
                                onMouseEnter={() => showToolsAfterDwell(message.message_id)}
                                onMouseLeave={hideToolsSoon}
                                /* RIGHT CLICK OPENS dChat's OWN MENU.
                                   R6 cancels the browser's menu over the
                                   messages so that Copy image and Save as
                                   are not offered; until now that left a
                                   right click doing nothing at all, which
                                   reads as the app being broken. It now
                                   does what a right click does in every
                                   other chat app: the same list as the
                                   three-dot button. */
                                onContextMenu={(e) => {
                                    // A right click inside a typing field is
                                    // the browser's, not ours: it is where
                                    // the spelling suggestions live.
                                    if (inABox(e)) return;
                                    e.preventDefault();
                                    if (message.deleted) return;
                                    showTools(message.message_id);
                                    openMenuAt(message.message_id, e);
                                }}
                            >
                            {/* A MESSAGE THAT IS A TASK LOOKS LIKE ONE.
                                A line turned into a task from the box keeps
                                its words and gains the task's own edge, so
                                the stream shows at a glance which lines are
                                jobs and which are chat. */}
                            <div className={`dz-message-body${message.ticket_id ? " is-task" : ""}`}>
                                {message.deleted ? (
                                    <p className="dz-message-gone">This message was deleted.</p>
                                ) : (
                                    <div
                                        className="dz-prose"
                                        // See the note at the top of this file.
                                        dangerouslySetInnerHTML={{ __html: message.body_html || "" }}
                                    />
                                )}

                                {/* THE TASK CARD. A system message carrying
                                    a task is drawn as a card rather than a
                                    line of text: the reference, who it is
                                    for and the status, with a click that
                                    opens the task. It keeps its own status
                                    up to date off the socket. See
                                    TicketCard.js and handover 030. */}
                                {!message.deleted && message.ticket_id && (
                                    <TicketCard ticket={message.ticket} />
                                )}

                                {/* The files, under whatever words came with
                                    them. A message can be nothing but
                                    files, which is why the words above are
                                    allowed to be empty. */}
                                {!message.deleted
                                    && Array.isArray(message.attachments)
                                    && message.attachments.length > 0 && (
                                    <div className="dz-attach-list">
                                        {message.attachments.map((file) => (
                                            // A RECORDING IS A PLAYER, NOT A
                                            // CHIP. Decided by the column the
                                            // server sets when it was recorded
                                            // here, never by the mime type: an
                                            // .m4a somebody attached on purpose
                                            // is a file.
                                            file.is_voice ? (
                                                <VoiceNote
                                                    key={file.attachment_id}
                                                    attachment={file}
                                                    mine={mine}
                                                    // The live tick if one has
                                                    // arrived this session,
                                                    // otherwise what the server
                                                    // sent with the page.
                                                    played={
                                                        (played || {})[file.attachment_id]
                                                        || file.played
                                                    }
                                                    onPlayed={(mark) => {
                                                        if (typeof onPlayed === "function") {
                                                            onPlayed(file.attachment_id, mark);
                                                        }
                                                    }}
                                                />
                                            ) : (
                                                <Attachment key={file.attachment_id} attachment={file} />
                                            )
                                        ))}
                                    </div>
                                )}

                                {/* Inside the bubble, as the frozen screen
                                    draws it: the replies belong to this
                                    message, and a link floating under the
                                    bubble reads as a separate thing. */}
                                {message.reply_count > 0 && !isThread && !message.deleted && (
                                    <button
                                        type="button"
                                        className="dz-thread-link"
                                        onClick={() => onReply(message)}
                                    >
                                        {message.reply_count} {message.reply_count === 1 ? "reply" : "replies"}
                                    </button>
                                )}

                                {message.edited && !message.deleted && (
                                    <span className="dz-message-edited" title="Edited">edited</span>
                                )}
                                {message.forwarded && (
                                    <span className="dz-message-edited">forwarded</span>
                                )}

                                {mine && !message.deleted && (
                                    <div className="dz-message-meta">
                                        {message.failed ? (
                                            <span className="dz-message-failed">
                                                Not sent. {message.failed}
                                            </span>
                                        ) : message.pending ? (
                                            <span>Sending</span>
                                        ) : (
                                            <>
                                                <time dateTime={message.created_time}>
                                                    {clockOf(message.created_time)}
                                                </time>
                                                {/* "Seen by 1" in a chat with
                                                    exactly one other person is
                                                    a count of something nobody
                                                    was counting. */}
                                                {typeof message.seen_by === "number" && message.seen_by > 0 && (
                                                    <span> - {isDm ? "Seen" : `Seen by ${message.seen_by}`}</span>
                                                )}
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* THE TWO MARKERS. A pin nobody can see is a
                                pin nobody will trust, and a saved message
                                with no mark on it is a button that looks
                                like it did nothing. The pin is shown to
                                everybody in the room; the bookmark is drawn
                                only on the reader's own copy, because what
                                somebody saved is nobody else's business. */}
                            {!message.deleted && (message.pinned || message.saved) && (
                                <div className="dz-message-marks">
                                    {message.pinned && (
                                        <span className="dz-message-mark" title="Pinned for everyone in this chat">
                                            <FiMapPin aria-hidden="true" /> Pinned
                                        </span>
                                    )}
                                    {message.saved && (
                                        <span className="dz-message-mark" title="You saved this. Only you can see that.">
                                            <FiBookmark aria-hidden="true" /> Saved
                                        </span>
                                    )}
                                </div>
                            )}

                            {message.reactions && message.reactions.length > 0 && (
                                <div className="dz-reactions">
                                    {message.reactions.map((r) => (
                                        <button
                                            type="button"
                                            key={r.emoji}
                                            className={`dz-reaction${r.mine ? " is-mine" : ""}`}
                                            onClick={() => onReact(message, r.emoji)}
                                            disabled={!canPost}
                                            title={r.mine ? "Take your reaction off" : "React"}
                                        >
                                            <span aria-hidden="true">{r.emoji}</span>
                                            <span>{r.count}</span>
                                        </button>
                                    ))}
                                </div>
                            )}

                            {/* ONE SET OF EMOJI AT A TIME. The hover bar
                                and the menu both carry the quick reactions,
                                so while the menu is open for this message
                                the bar goes away: two rows of the same four
                                faces, one on top of the other, read as the
                                app having opened twice. */}
                            {!message.deleted && !(menu && menu.id === message.message_id) && (
                                <div className="dz-message-tools" role="group" aria-label="Message actions">
                                    {canPost && (
                                        <div className="dz-quick">
                                            {QUICK.map((emoji) => (
                                                <button
                                                    type="button"
                                                    key={emoji}
                                                    className="dz-icon-button dz-icon-button--sm"
                                                    onClick={() => onReact(message, emoji)}
                                                    title={`React ${emoji}`}
                                                >
                                                    <span aria-hidden="true">{emoji}</span>
                                                    <span className="dz-visually-hidden">React {emoji}</span>
                                                </button>
                                            ))}
                                            <span className="dz-icon-button dz-icon-button--sm is-static" aria-hidden="true">
                                                <FiSmile />
                                            </span>
                                        </div>
                                    )}

                                    {!isThread && canPost && (
                                        <button
                                            type="button"
                                            className="dz-icon-button dz-icon-button--sm"
                                            onClick={() => onReply(message)}
                                            title="Reply in a thread"
                                        >
                                            <FiCornerUpLeft aria-hidden="true" />
                                            <span className="dz-visually-hidden">Reply in a thread</span>
                                        </button>
                                    )}

                                    {/* ESCALATE WAS HERE, on every message,
                                        and R2 removed it. An escalation is
                                        raised on the Escalations page now
                                        and nowhere else, so a message no
                                        longer carries one with it. */}

                                    {/* Only while it can still be edited.
                                        See canEditNow at the top. */}
                                    {mine && canPost && canEditNow(message) && (
                                        <button
                                            type="button"
                                            className="dz-icon-button dz-icon-button--sm"
                                            onClick={() => onEdit(message)}
                                            title="Edit"
                                        >
                                            <FiEdit2 aria-hidden="true" />
                                            <span className="dz-visually-hidden">Edit</span>
                                        </button>
                                    )}

                                    {(mine || onDelete.canAlways) && (
                                        <button
                                            type="button"
                                            className="dz-icon-button dz-icon-button--sm dz-icon-button--danger"
                                            onClick={() => onDelete(message)}
                                            title={mine ? "Delete" : "Delete as an admin"}
                                        >
                                            <FiTrash2 aria-hidden="true" />
                                            <span className="dz-visually-hidden">
                                                {mine ? "Delete" : "Delete as an admin"}
                                            </span>
                                        </button>
                                    )}

                                    {/* NO LONGER A DECORATION. This was a
                                        span with an icon in it and nothing
                                        behind it, which is BIG 3 item 2. */}
                                    <button
                                        type="button"
                                        className="dz-icon-button dz-icon-button--sm"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            openMenuAt(message.message_id, e);
                                        }}
                                        aria-haspopup="menu"
                                        aria-expanded={menu && menu.id === message.message_id ? "true" : "false"}
                                        title="More"
                                    >
                                        <FiMoreHorizontal aria-hidden="true" />
                                        <span className="dz-visually-hidden">More</span>
                                    </button>
                                </div>
                            )}

                            {/* dChat's OWN MESSAGE MENU. Opened by the
                                three-dot button above or by a right click
                                on the bubble, and the same list either way.
                                position: fixed, placed where the pointer
                                was, so it is not clipped by the scroller.

                                NO COPY ITEM. See the note on `menu` at the
                                top of this file. */}
                            {menu && menu.id === message.message_id && !message.deleted && (
                                <div
                                    className="dz-msg-menu"
                                    role="menu"
                                    aria-label="Message actions"
                                    ref={menuRef}
                                    style={{ top: menu.at.y, left: menu.at.x }}
                                >
                                    {canPost && (
                                        <div className="dz-msg-menu-react" role="group" aria-label="React">
                                            {QUICK.map((emoji) => (
                                                <button
                                                    type="button"
                                                    key={emoji}
                                                    className="dz-icon-button dz-icon-button--sm"
                                                    onClick={() => { setMenu(null); onReact(message, emoji); }}
                                                    title={`React ${emoji}`}
                                                >
                                                    <span aria-hidden="true">{emoji}</span>
                                                    <span className="dz-visually-hidden">React {emoji}</span>
                                                </button>
                                            ))}
                                        </div>
                                    )}

                                    {!isThread && canPost && (
                                        <button type="button" role="menuitem"
                                            onClick={() => { setMenu(null); onReply(message); }}>
                                            Reply in a thread
                                        </button>
                                    )}

                                    {/* PIN AND SAVE. F1 page 11, feature 20:
                                        "Pin key messages for the group; save
                                        messages for yourself", reached from
                                        "Message menu, Pin or Save". This is
                                        that menu, so this is where they go.

                                        PIN IS THE ROOM'S AND SAVE IS YOURS.
                                        Pinning shows to everybody in the
                                        conversation and anybody in it can
                                        undo it; saving is private and no
                                        screen anywhere shows one person what
                                        another has saved. */}
                                    {canPost && onPin && (
                                        <button type="button" role="menuitem"
                                            onClick={() => { setMenu(null); onPin(message); }}>
                                            {message.pinned ? "Unpin for everyone" : "Pin for everyone"}
                                        </button>
                                    )}

                                    {onSave && (
                                        <button type="button" role="menuitem"
                                            onClick={() => { setMenu(null); onSave(message); }}>
                                            {message.saved ? "Remove from saved" : "Save for me"}
                                        </button>
                                    )}

                                    {mine && canPost && canEditNow(message) && (
                                        <button type="button" role="menuitem"
                                            onClick={() => { setMenu(null); onEdit(message); }}>
                                            Edit
                                        </button>
                                    )}

                                    {(mine || onDelete.canAlways) && (
                                        <button type="button" role="menuitem" className="is-danger"
                                            onClick={() => { setMenu(null); onDelete(message); }}>
                                            {mine ? "Delete" : "Delete as an admin"}
                                        </button>
                                    )}

                                    {/* "More" is the one item that does not
                                        close the menu: it opens the detail
                                        underneath, which is what somebody
                                        wanted to know. Sent, edited, seen -
                                        the three facts the bubble has room
                                        for only one of. */}
                                    <button type="button" role="menuitem"
                                        aria-expanded={menu.more ? "true" : "false"}
                                        onClick={() => setMenu((was) => was && { ...was, more: !was.more })}>
                                        {menu.more ? "Less" : "More"}
                                    </button>

                                    {menu.more && (
                                        <dl className="dz-msg-menu-info">
                                            <dt>Sent</dt>
                                            <dd>{clockOf(message.created_time)}, {dayLabel(message.created_time)}</dd>
                                            {message.edited && (<><dt>Edited</dt><dd>yes</dd></>)}
                                            {mine && typeof message.seen_by === "number" && (
                                                <><dt>Seen by</dt><dd>{message.seen_by}</dd></>
                                            )}
                                            {mine && !canEditNow(message) && (
                                                <>
                                                    <dt>Editing</dt>
                                                    <dd>
                                                        {Number(messageEditWindowHours) > 0
                                                            ? "closed, it is older than the edit window"
                                                            : "switched off for everybody"}
                                                    </dd>
                                                </>
                                            )}
                                        </dl>
                                    )}
                                </div>
                            )}
                            </div>
                        </article>
                    </React.Fragment>
                );
            })}

            <div ref={endRef} />
        </div>
    );
}
