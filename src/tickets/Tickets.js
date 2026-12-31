// The Tickets screen. Tasks between two people.
//
// ALL THREE PARTS: the list, the detail underneath a row, the form that
// makes one, the whole life of one - Done and Reopen, changing the ETA,
// handing the work on, the cancel request and its answer - and the comment
// thread with faces on it. The card that drops into the DM is drawn by
// src/chat/TicketCard.js, Assign as task lives in the composer's Send
// dropdown, and the Tasks and Mentions chips are in the chat list.
//
// EVERY BUTTON ASKS THE SERVER WHETHER IT MAY EXIST. The detail arrives with
// a `can` object the server worked out from the row, and each button is
// drawn from one field of it. A greyed button carries the reason as its
// title and its own label, because CLAUDE.md asks that a disabled button say
// what is missing, and "Only the person who assigned it can reopen it" tells
// somebody who to go and ask.
//
// ONE SCREEN, NOT TWO, the same shape Escalations settled on: the list is
// the screen and an item opens underneath itself. Two screens would mean two
// places to get the wording of an ETA right.
//
// EVERY TIME ON THIS PAGE IS READ IN THE READER'S OWN ZONE, with the zone
// named beside it. Correction 2: a client in New York sets 1:00 PM EST and
// sees 1:00 PM EST; Chennai sees 11:30 PM IST, and the date shown moves with
// it where the conversion lands on another day. The server sends a moment
// and never a formatted time, so the two readers cannot be told different
// things.
//
// OVERDUE IS WORKED OUT FROM THAT SAME MOMENT, on a timer that ticks each
// minute, so a row turns red for everybody at the same instant wherever they
// are sitting. The server sends its own reading of it too, for the first
// paint; after that this page keeps itself honest rather than going back to
// ask.
//
// NOTHING HERE IS A PERMISSION. Every button calls a route that works out
// for itself who is asking. An admin sees tasks and cannot act on them,
// which is sir's answer 9, and the server is where that is true.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
    FiBell, FiCheck, FiCheckSquare, FiClock, FiCornerUpLeft, FiEdit2, FiPlay, FiPlus,
    FiRotateCcw, FiSlash, FiTrash2, FiUser, FiUserPlus, FiX,
} from "react-icons/fi";
import { api } from "../api";
import { useSession } from "../session";
import { ticketsChanged } from "./useTicketBadge";
import { getSocket } from "../realtime";
import { whenWithZone, deviceZone } from "../utils/when";
import DateField, { deviceDay } from "../utils/DateField";
import { dzConfirm } from "../ui/Confirm";
import followTheRow from "../utils/followTheRow";
import "./Tickets.css";

// THE SAME FOUR FACES THE CHAT OFFERS, and deliberately the same four: a
// person who has learned that the tick means "done, thanks" in a message
// should not have to learn a different set in a task. src/chat/MessageList.js
// holds the other copy; four strings are cheaper than a shared module that
// couples the chat to the tasks page.
const QUICK = ["✅", "\u{1F44D}", "\u{1F64F}", "\u{1F440}"];

// Sir's three roles, as the three ways somebody looks at their own list.
const ROLES = [
    { value: "all", label: "All my tasks" },
    { value: "assigned", label: "Assigned by me" },
    // "I own" was accurate and nobody read it that way. It is the one
    // the person it was given to looks for, and "Assigned for me" is the
    // phrase they already use. It sits next to "Assigned by me", which is
    // the other half of the same sentence.
    { value: "owned", label: "Assigned for me" },
    { value: "working", label: "I am working on" },
];

// THE LIFE OF A TASK, IN FOUR WORDS AND ONE COLOUR.
//
//   Open         assigned, and nobody has started it
//   In progress  the person it is for pressed Start
//   Done         they finished it
//   Cancelled    the assigner asked, the owner accepted
//
// Overdue is NOT one of them. It is a reading of the clock: a task that is
// open or in progress, with an ETA that has gone. It sits among the filter
// chips because that is where somebody looks for it.
//
// Open is back. Correction 3 removed it on the grounds that there would be
// nothing to start; Pavithran, 29 December, having used it: a task said IN
// PROGRESS while the person it was for had not opened dChat. Handover 039.
const STATUSES = [
    { value: "all", label: "All" },
    { value: "open", label: "Open" },
    { value: "in_progress", label: "In progress" },
    { value: "overdue", label: "Overdue" },
    { value: "done", label: "Done" },
    { value: "cancelled", label: "Cancelled" },
];

const STATUS_WORD = {
    open: "Open",
    in_progress: "In progress",
    done: "Done",
    cancelled: "Cancelled",
};

// WHAT TO SAY WHEN SOMETHING HAPPENS TO A TASK WHILE YOU ARE LOOKING AT
// THE PAGE. Pavithran, 29 December: "i commented in a task by the assigned
// didn't got any notification in that task inisde the ticket page every
// action should get notified". The thread redrew itself, which is right
// and is not the same as being told.
//
// THE REFERENCE AND THE VERB, NEVER THE WORDS. A line that said what
// somebody had just commented would put a person's sentence on a screen
// that may be in a meeting room, and that is the rule the email and the
// escalation toast already follow.
const HAPPENED = {
    comment: "a new comment",
    assigned: "was assigned to you",
    started: "has been started",
    eta_changed: "has a new ETA",
    handed_on: "has been handed on",
    done: "has been marked done",
    reopened: "has been reopened",
    cancel_requested: "has a cancel request waiting",
    cancel_accepted: "has been cancelled",
    cancel_declined: "carries on: the cancel was declined",
    overdue: "has gone past its ETA",
};

// How long the line at the top of the page stays. Long enough to read a
// reference and look down the list for it.
const TOLD_MS = 9000;

// How often the page re-reads the clock so a task turns red on time. A
// minute, which is the smallest unit the ETA picker offers, so nothing can
// sit visibly overdue without being marked.
const TICK = 30 * 1000;

export default function Tickets() {
    const { can } = useSession();
    const [params, setParams] = useSearchParams();

    const [tickets, setTickets] = useState([]);
    const [loading, setLoading] = useState(true);
    const [trouble, setTrouble] = useState("");
    const [openId, setOpenId] = useState(null);
    const [composing, setComposing] = useState(false);
    // "TKT-003 has a new comment", at the top of the page, for nine
    // seconds. And which tasks have moved since you last opened them.
    const [told, setTold] = useState(null);
    const [fresh, setFresh] = useState({});
    // Ticks so overdue is recomputed; the value itself is never read.
    const [, setNow] = useState(Date.now());

    // "mine", not "role": the boundary suite bans an identity-shaped query
    // parameter in the address bar, and it is right to. This one says which
    // of my three roles on a task to list, never who I am.
    const mine = params.get("mine") || "all";
    const status = params.get("status") || "all";
    // Set by Assign as task in a chat, and by a task card. The address bar
    // is the right place for both: it survives a reload and it is how the
    // chat hands over without the two screens having to know each other.
    const wantOwner = params.get("owner") || "";
    const wantNew = params.get("new") === "1";
    const wantOpen = Number(params.get("open")) || 0;

    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), TICK);
        return () => clearInterval(t);
    }, []);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const data = await api.get(`/api/v1/tickets?mine=${mine}&status=${status}`);
            const rows = Array.isArray(data.tickets) ? data.tickets : [];
            setTickets(rows);
            setTrouble("");
            // Handed back so the caller can see whether the row it just
            // acted on is still in this list. See followTheRow.
            return rows;
        } catch (e) {
            setTrouble(e.message || "Could not load your tasks.");
            return null;
        } finally {
            setLoading(false);
        }
    }, [mine, status]);

    useEffect(() => { load(); }, [load]);

    // ── ARRIVING FROM A CHAT ─────────────────────────────────────────────
    //
    // ?new=1&owner=... from Assign as task: open the form with that person
    // in it. ?open=14 from a task card: open that task's detail.
    //
    // THE PARAMETERS ARE CLEARED ONCE THEY HAVE BEEN ACTED ON, so a reload
    // does not reopen a form somebody has just closed, and so the address
    // bar does not keep somebody else's member key in it after the task has
    // been made. `new`, `owner` and `open` go; `mine` and `status` stay,
    // because those are the person's own view of their list.
    useEffect(() => {
        if (!wantNew && !wantOpen) return;
        if (wantNew) setComposing(true);
        if (wantOpen) setOpenId(wantOpen);
        const next = new URLSearchParams(params);
        next.delete("new");
        next.delete("owner");
        next.delete("open");
        setParams(next, { replace: true });
        // `params` and `setParams` are deliberately left out: this runs for
        // the arrival, and including them would make it run again for the
        // clearing it does itself.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wantNew, wantOpen]);

    const setFilter = (name, value) => {
        const next = new URLSearchParams(params);
        if (value === "all") next.delete(name);
        else next.set(name, value);
        setParams(next, { replace: true });
    };

    const afterCreate = (ticket) => {
        setComposing(false);
        ticketsChanged();
        load();
        if (ticket) setOpenId(ticket.ticket_id);
    };

    // Anything that moved a task: refresh the list and move the rail badge.
    // ── THE ROW YOU JUST ACTED ON DOES NOT GET TO VANISH ─────────────────
    //
    // The same bug the Escalations page had, found there on 31 December
    // and the same here: mark a task done while standing on the Open chip
    // and the row leaves the list, the detail closes with it, and the
    // screen says there is nothing here. The tab follows the row instead,
    // and a task that has gone from every chip says so in words. The rule
    // is in src/utils/followTheRow.js, shared so the two pages cannot
    // drift apart.
    const afterChange = useCallback(async (moved) => {
        ticketsChanged();
        const rows = await load();
        if (!moved || !Array.isArray(rows)) return;

        const { move, gone } = followTheRow({
            filter: status,
            stillThere: rows.some((t) => t.ticket_id === moved.id),
            nextStatus: moved.status,
            known: STATUSES.map((f) => f.value),
        });

        if (move) {
            const chip = STATUSES.find((f) => f.value === move);
            setTold({
                reference: moved.reference,
                what: `is ${chip ? chip.label.toLowerCase() : move} now, so you are looking at ${chip ? chip.label : move}`,
                // Finished is good news and the line goes green for it,
                // the same as a resolved escalation. Everything else keeps
                // the orange, which means "something moved".
                tone: move === "done" ? "done" : "",
                at: Date.now(),
            });
            const next = new URLSearchParams(params);
            next.set("status", move);
            setParams(next, { replace: true });
            // The detail stays open: openId is untouched, and the row is
            // in the list we are about to show.
        } else if (gone) {
            setTold({
                reference: moved.reference,
                what: "is no longer in this view",
                at: Date.now(),
            });
            setOpenId(null);
        }
        // `params` and `setParams` are read for the one hop and would make
        // this run again for the change it makes itself.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load, status]);

    // SOMEBODY ELSE MOVED A TASK, OR SAID SOMETHING ON ONE.
    //
    // Part 2 sends ticket:update to the people on a task, so the other side
    // sees Done, a new ETA or a cancel answer without reloading. The sweeper
    // sends the same event when an ETA passes, which is how a row turns red
    // for both people at once rather than at each person's next refresh.
    // ticket:comment is the thread: a comment, an edit, a removal or a face.
    //
    // BOTH NOW SAY SO. The list reloading quietly is not being told, and a
    // comment somebody left you five minutes ago is exactly the thing this
    // page exists to put in front of you. One line at the top, and a mark
    // on the row until you open it.
    useEffect(() => {
        const socket = getSocket();
        if (!socket || typeof socket.on !== "function") return undefined;
        const heard = (payload, fallback) => {
            ticketsChanged();
            load();
            const id = Number(payload && payload.ticket_id);
            const reference = (payload && payload.reference)
                || (id ? `TKT-${String(id).padStart(3, "0")}` : "A task");
            const what = HAPPENED[(payload && payload.event) || fallback]
                || "has changed";
            setTold({ reference, what, at: Date.now() });
            if (id) setFresh((was) => ({ ...was, [id]: true }));
        };
        const onMoved = (payload) => heard(payload, "");
        const onSaid = (payload) => heard(payload, "comment");
        socket.on("ticket:update", onMoved);
        socket.on("ticket:comment", onSaid);
        return () => {
            socket.off("ticket:update", onMoved);
            socket.off("ticket:comment", onSaid);
        };
    }, [load]);

    // The line fades. The mark on the row does not: it goes when the task
    // is opened, because that is the moment somebody has actually looked.
    useEffect(() => {
        if (!told) return undefined;
        const timer = setTimeout(() => setTold(null), TOLD_MS);
        return () => clearTimeout(timer);
    }, [told]);

    useEffect(() => {
        if (!openId) return;
        setFresh((was) => (was[openId] ? { ...was, [openId]: false } : was));
    }, [openId]);

    if (!can || !can.tickets) {
        return (
            <div className="dz-page dz-tkt">
                <p className="dz-tkt-empty">Tasks are not switched on for your account.</p>
            </div>
        );
    }

    return (
        <div className="dz-page dz-tkt">
            <header className="dz-page-head dz-tkt-head">
                <div>
                    <h1 className="dz-page-title">Tickets</h1>
                    <p className="dz-page-summary">
                        Tasks between you and the people you work with. Every ETA is
                        shown in your own time zone.
                    </p>
                </div>
                <button
                    type="button"
                    className="dz-button dz-button--primary dz-tkt-new"
                    onClick={() => setComposing(true)}
                >
                    <FiPlus aria-hidden="true" /> New task
                </button>
            </header>

            {/* SOMETHING HAPPENED WHILE YOU WERE LOOKING. The reference and
                the verb, never the words. It fades after nine seconds; the
                mark on the row stays until the task is opened. */}
            {told && (
                <p
                    className={`dz-tkt-told${told.tone === "done" ? " is-done" : ""}`}
                    role="status"
                >
                    <FiBell aria-hidden="true" />
                    <strong>{told.reference}</strong> {told.what}.
                </p>
            )}

            {composing && (
                <NewTask
                    onClose={() => setComposing(false)}
                    onCreated={afterCreate}
                    wantOwner={wantOwner}
                />
            )}

            <div className="dz-tkt-filters">
                <div className="dz-chips" role="group" aria-label="Whose task">
                    {ROLES.map((f) => (
                        <button
                            key={f.value}
                            type="button"
                            className={`dz-chip${mine === f.value ? " is-on" : ""}`}
                            onClick={() => setFilter("mine", f.value)}
                            aria-pressed={mine === f.value}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>
                <div className="dz-chips" role="group" aria-label="Status">
                    {STATUSES.map((f) => (
                        <button
                            key={f.value}
                            type="button"
                            className={`dz-chip${status === f.value ? " is-on" : ""}`}
                            onClick={() => setFilter("status", f.value)}
                            aria-pressed={status === f.value}
                        >
                            {f.label}
                        </button>
                    ))}
                </div>
            </div>

            {trouble && <p className="dz-tkt-trouble" role="status">{trouble}</p>}
            {loading && <p className="dz-tkt-empty">Loading tasks.</p>}

            {!loading && !trouble && tickets.length === 0 && (
                <p className="dz-tkt-empty">
                    {mine === "all" && status === "all"
                        ? "No tasks yet. Press New task to assign one."
                        : "No tasks match that filter."}
                </p>
            )}

            <ul className="dz-tkt-list">
                {tickets.map((t) => (
                    <TicketRow
                        key={t.ticket_id}
                        item={t}
                        open={openId === t.ticket_id}
                        isFresh={Boolean(fresh[t.ticket_id]) && openId !== t.ticket_id}
                        onToggle={() => setOpenId(openId === t.ticket_id ? null : t.ticket_id)}
                        onChanged={afterChange}
                    />
                ))}
            </ul>
        </div>
    );
}

// Overdue, read off the moment rather than off anything the server wrote
// down. The server sends its own reading for the first paint; this keeps it
// true as the minutes pass without asking again.
function isOverdue(item) {
    // NO DEADLINE, NEVER LATE. Handover 038 let a task carry no ETA at all,
    // and Number(null) is 0, which reads as 1970 and would paint every one
    // of those red forever.
    if (item.eta_ms === null || item.eta_ms === undefined) return false;
    // Open counts. A task nobody has started is exactly the kind that goes
    // quietly past its date.
    const living = item.status === "open" || item.status === "in_progress";
    return living && Number(item.eta_ms) < Date.now();
}

// What a task's deadline says when it has none. One sentence, in one place,
// so the row, the panel and the card cannot word it differently.
const NO_ETA = "No ETA";
function hasEta(item) {
    return item && item.eta_ms !== null && item.eta_ms !== undefined;
}

function TicketRow({ item, open, isFresh, onToggle, onChanged }) {
    const overdue = isOverdue(item);
    const state = overdue ? "overdue" : item.status;

    return (
        <li className={`dz-tkt-item${open ? " is-open" : ""}${isFresh ? " is-fresh" : ""} is-${state}`}>
            <button
                type="button"
                className="dz-tkt-row"
                onClick={onToggle}
                aria-expanded={open}
            >
                <span className="dz-tkt-ref">{item.reference}</span>
                <span className="dz-tkt-title">{item.title}</span>
                {/* UNTIL YOU OPEN IT. A line that fades is no use to
                    somebody who was making tea when it appeared. */}
                {isFresh && <span className="dz-tkt-newmark">New</span>}
                <span className={`dz-tkt-state dz-tkt-state--${state}`}>
                    {overdue ? "Overdue" : STATUS_WORD[item.status]}
                </span>
            </button>

            <p className="dz-tkt-sub">
                <span className="dz-tkt-who">
                    <FiUser aria-hidden="true" />
                    {item.assigner.name} asked {item.owner.name}
                </span>
                {!item.worker_is_owner && (
                    <span className="dz-tkt-who">
                        {item.worker.name} is working on it
                    </span>
                )}
                <span className={`dz-tkt-eta${overdue ? " is-late" : ""}${hasEta(item) ? "" : " is-none"}`}>
                    <FiClock aria-hidden="true" />
                    {hasEta(item) ? whenWithZone(item.eta_ms) : NO_ETA}
                </span>
                <span className="dz-tkt-tag">{item.client_name} - {item.team_name}</span>
            </p>

            {open && <TicketDetail item={item} onChanged={onChanged} />}
        </li>
    );
}

// ── The detail ───────────────────────────────────────────────────────────
//
// It reads the task again when it opens, because the LIST does not carry the
// rights, the cancel reason or the comment thread, and a screen that guessed
// at any of the three would be guessing about what somebody is allowed to do.
//
// The row it was opened from is drawn immediately and replaced when the read
// comes back, so the panel never opens empty.
function TicketDetail({ item, onChanged }) {
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState("");
    // WHAT JUST HAPPENED, SAID OUT LOUD. Pavithran, 29 December: "i am not
    // sure after i handle the task to another person i got any popup or
    // not". A button that changes a fact on the other side of the screen
    // and says nothing leaves a person pressing it twice.
    const [said, setSaid] = useState("");

    const read = useCallback(async () => {
        try {
            const data = await api.get(`/api/v1/tickets/${item.ticket_id}`);
            setState(data);
            setTrouble("");
        } catch (e) {
            setTrouble(e.message || "Could not open that task.");
        }
    }, [item.ticket_id]);

    useEffect(() => { read(); }, [read]);

    // ── THE OPEN TASK KEEPS ITSELF UP TO DATE ────────────────────────────
    //
    // Pavithran, 29 December: a thumbs up left from the other account did
    // not appear until he reloaded. The page above listens for
    // ticket:update and reloads the LIST, which is the status and the ETA;
    // nothing was listening for the thread, which is where a comment, an
    // edit, a removal and a face all land.
    //
    // Both events are taken here, and both only for THIS task: a thread
    // moving on some other task is the list's business, not this panel's.
    // read() asks the server afresh, so a screen can never draw a comment
    // the fence would not have given it.
    const ticketId = item.ticket_id;
    useEffect(() => {
        const socket = getSocket();
        if (!socket || typeof socket.on !== "function") return undefined;
        const mine = (payload) => {
            if (!payload || Number(payload.ticket_id) !== Number(ticketId)) return;
            read();
        };
        socket.on("ticket:comment", mine);
        socket.on("ticket:update", mine);
        return () => {
            socket.off("ticket:comment", mine);
            socket.off("ticket:update", mine);
        };
    }, [ticketId, read]);

    // One place that calls a route, says what went wrong, and refreshes both
    // the panel and the list. Every button goes through it, so no button can
    // forget to do one of the three.
    const act = useCallback(async (label, run, worked) => {
        setBusy(label);
        setTrouble("");
        setSaid("");
        try {
            const data = await run();
            if (worked) setSaid(typeof worked === "function" ? worked(data) : worked);
            if (data && data.ticket) setState((was) => ({ ...(was || {}), ...data }));
            else await read();
            // The list carries the status and the ETA, and the rail badge
            // carries the count. Both move with this. The status goes with
            // it so the page can follow the row if this action has just
            // taken it off the chip somebody is standing on; null when the
            // server did not hand one back, which still gets a word said
            // if the row has left the list.
            if (onChanged) {
                onChanged({
                    id: item.ticket_id,
                    status: (data && data.ticket && data.ticket.status) || null,
                    reference: item.reference,
                });
            }
        } catch (e) {
            setTrouble(e.message || "Could not do that.");
        } finally {
            setBusy("");
        }
    }, [onChanged, read, item.ticket_id, item.reference]);

    // It fades. A confirmation that stays forever stops being read, and the
    // fact it confirms is on the screen beside it anyway.
    useEffect(() => {
        if (!said) return undefined;
        const timer = setTimeout(() => setSaid(""), 6000);
        return () => clearTimeout(timer);
    }, [said]);

    const live = (state && state.ticket) || item;
    const can = (state && state.can) || {};
    const why = (state && state.why) || {};

    // THE RIGHT HAND COLUMN LIGHTS UP WHEN THE PERSON ON IT CHANGES, so
    // handing the work on is visibly a thing that happened rather than a
    // name that is quietly different from the one you read a moment ago.
    const workerKey = live.worker && live.worker.key;
    const knownWorker = useRef(workerKey);
    const [workerMoved, setWorkerMoved] = useState(false);
    useEffect(() => {
        if (knownWorker.current === undefined || knownWorker.current === workerKey) {
            knownWorker.current = workerKey;
            return undefined;
        }
        knownWorker.current = workerKey;
        setWorkerMoved(true);
        const timer = setTimeout(() => setWorkerMoved(false), 3000);
        return () => clearTimeout(timer);
    }, [workerKey]);

    // TWO COLUMNS, THE WAY A TICKET TOOL IS LAID OUT. Pavithran,
    // 29 December: five equal columns gave the comment box a 240 pixel
    // slot, so the thread - the part people actually use - was the
    // narrowest thing on the screen. The work goes on the left and is as
    // wide as the screen allows; the facts go in a column down the right,
    // where they are read and not typed into.
    return (
        <div className="dz-tkt-detail">
            {trouble && <p className="dz-tkt-trouble" role="alert">{trouble}</p>}
            {said && <p className="dz-tkt-worked" role="status">{said}</p>}

            <div className="dz-tkt-main">
                <TicketActions
                    item={live}
                    can={can}
                    why={why}
                    busy={busy}
                    act={act}
                    onDone={read}
                />
                {live.description && (
                    <section className="dz-tkt-panel">
                        <h3 className="dz-tkt-panel-title">What it is</h3>
                        <p className="dz-tkt-desc">{live.description}</p>
                    </section>
                )}
                <TicketComments
                    ticketId={live.ticket_id}
                    comments={(state && state.comments) || []}
                    canComment={Boolean(can.comment)}
                    onChanged={(comments) => setState((was) => ({ ...(was || {}), comments }))}
                />
            </div>

            <aside className="dz-tkt-side">
            <section className="dz-tkt-panel">
                <h3 className="dz-tkt-panel-title">Who</h3>
                <dl className="dz-tkt-facts">
                    <div>
                        <dt>Assigned by</dt>
                        <dd>{live.assigner.name}{live.i_am.assigner ? " (you)" : ""}</dd>
                    </div>
                    <div>
                        <dt>Owner</dt>
                        <dd>
                            {live.owner.name}{live.i_am.owner ? " (you)" : ""}
                            <span className="dz-tkt-note">The owner never changes.</span>
                        </dd>
                    </div>
                    <div>
                        <dt>Working on it</dt>
                        <dd className={workerMoved ? "is-fresh" : ""}>
                            {live.worker.name}{live.i_am.worker ? " (you)" : ""}
                            {live.worker_is_owner && (
                                <span className="dz-tkt-note">The owner, so far.</span>
                            )}
                        </dd>
                    </div>
                </dl>
            </section>

            <section className="dz-tkt-panel">
                <h3 className="dz-tkt-panel-title">When</h3>
                <dl className="dz-tkt-facts">
                    <div>
                        <dt>ETA</dt>
                        <dd className={isOverdue(live) ? "is-late" : ""}>
                            {hasEta(live) ? whenWithZone(live.eta_ms) : NO_ETA}
                            {isOverdue(live) && <span className="dz-tkt-note">Past the ETA and not done.</span>}
                            {!hasEta(live) && (
                                <span className="dz-tkt-note">
                                    This one has no deadline, so it is never late. Set one whenever it needs one.
                                </span>
                            )}
                        </dd>
                    </div>
                    {hasEta(live) && (
                    <div>
                        <dt>Set in</dt>
                        <dd>
                            {live.eta_zone}
                            <span className="dz-tkt-note">
                                The zone whoever set it was in. You are reading it in yours.
                            </span>
                        </dd>
                    </div>
                    )}
                    <div>
                        <dt>Assigned</dt>
                        <dd>{whenWithZone(item.created_ms)}</dd>
                    </div>
                    {live.status === "done" && (
                        <div>
                            <dt>Done</dt>
                            <dd>{whenWithZone(item.done_ms)}</dd>
                        </div>
                    )}
                </dl>
            </section>

            <section className="dz-tkt-panel">
                <h3 className="dz-tkt-panel-title">Workspace</h3>
                <p className="dz-tkt-desc">{live.client_name} - {live.team_name}</p>
            </section>

            {live.conversation_id ? (
                <p className="dz-tkt-later">
                    A card for this task sits in the chat between the two of you.
                </p>
            ) : (
                <p className="dz-tkt-later">
                    There is no chat between the two of you, so there is no card
                    in one. The task works exactly the same.
                </p>
            )}
            </aside>
        </div>
    );
}

// ONE BUTTON, THREE STATES: there, greyed, or absent.
//
// There when the server said yes. Greyed, with the server's own sentence as
// its label and its title, when the right belongs to this person's role and
// the task will not allow it this minute: CLAUDE.md asks that a disabled
// button say what is missing, and "There is a cancel request waiting. Answer
// that first." is an instruction, while a dead grey rectangle is a bug.
// Absent when the right was never this person's, because explaining a button
// somebody will never have is noise. The server decides which of the three
// by sending `can` and `why`, and sends a reason only for the second.
function Act({ right, can, why, busy, doing, icon: Icon, label, working, className, expanded, onPress }) {
    const allowed = Boolean(can[right]);
    const reason = why[right];
    if (!allowed && !reason) return null;

    const dead = !allowed;
    return (
        <button
            type="button"
            className={`dz-button${className ? ` ${className}` : ""}`}
            disabled={dead || Boolean(busy)}
            title={dead ? reason : undefined}
            aria-expanded={expanded === undefined ? undefined : expanded}
            onClick={dead ? undefined : onPress}
        >
            <Icon aria-hidden="true" />
            {dead ? reason : (doing && busy === doing ? working : label)}
        </button>
    );
}

// ── What you can do to a task ────────────────────────────────────────────
//
// SEVEN THINGS, AND NO PERSON EVER SEES ALL SEVEN. Each is drawn from one field
// of the `can` object the server sent, and the server worked that out from
// the row. Nothing here is a permission: pressing a button somebody should
// not have gets a 403 with the same sentence the button would have shown.
//
// A BUTTON THAT CANNOT BE PRESSED SAYS WHY, in its title and in a line
// beside the row, because "Reopen" greyed out with no explanation makes a
// person think the app is broken, while "Only the person who assigned it
// can reopen it" tells them who to ask.
//
// AN ADMIN SEES NO BUTTONS AT ALL, only a line saying so. Sir's answer 9.
function TicketActions({ item, can, why, busy, act, onDone }) {
    const [etaOpen, setEtaOpen] = useState(false);
    const [handOpen, setHandOpen] = useState(false);
    const [cancelOpen, setCancelOpen] = useState(false);

    const RIGHTS = ["start", "markDone", "reopen", "changeEta", "handOn",
        "requestCancel", "answerCancel"];
    const nothing = RIGHTS.every((r) => !can[r]);
    // NOT ONE BUTTON AND NOT ONE REASON. The server drops the reason for a
    // right that cannot apply to the task as it stands, so a finished task
    // leaves this whole row empty rather than holding five grey rectangles
    // describing empty states. When it is empty it says one thing instead.
    const silent = nothing && RIGHTS.every((r) => !why[r]);

    // The cancel request, waiting. It is the loudest thing on the panel when
    // it is there, because somebody is being asked to stop work.
    const waiting = item.cancel_state === "pending";

    return (
        <section className="dz-tkt-panel dz-tkt-actions-panel">
            <h3 className="dz-tkt-panel-title">What you can do</h3>

            {/* EITHER SIDE MAY HAVE ASKED, so the banner names them. The
                person who asked is never the person who answers. */}
            {waiting && (
                <div className="dz-tkt-asked" role="status">
                    <strong>
                        {item.cancel_asked_by
                            ? `${item.cancel_asked_by.name} asked for this to be cancelled.`
                            : "A cancel has been asked for."}
                    </strong>
                    {can.answerCancel
                        ? " You decide. Accepting ends the task for good."
                        : " It is with the other person now."}
                </div>
            )}

            {item.status === "cancelled" && (
                <p className="dz-tkt-note">
                    This task was cancelled, and a cancelled task is finished.
                    The thread below is the record of why.
                </p>
            )}

            {can.administer && nothing && (
                <p className="dz-tkt-note">
                    You can see this task because you are an admin. Admins do not
                    act on somebody else's task, so there is nothing to press here.
                </p>
            )}

            {silent && !can.administer && item.status !== "cancelled" && (
                <p className="dz-tkt-note">
                    {item.status === "done"
                        ? "This one is finished. Only the person who assigned it can reopen it."
                        : "Nothing for you to press on this task. You can still comment."}
                </p>
            )}

            <div className="dz-tkt-actions">
                {/* START, FIRST, AND THE ONLY ORANGE BUTTON ON AN OPEN
                    TASK. It is the one move that is anybody's to make on a
                    task nobody has begun, and the person it belongs to is
                    the person it was assigned to. Handover 039. */}
                <Act
                    right="start" can={can} why={why} busy={busy} doing="start"
                    icon={FiPlay} label="Start it" working="Starting."
                    className="dz-button--primary"
                    onPress={() => act("start", () =>
                        api.post(`/api/v1/tickets/${item.ticket_id}/start`),
                    "Started. It reads In progress for everybody on it now.")}
                />

                <Act
                    right="markDone" can={can} why={why} busy={busy} doing="done"
                    icon={FiCheck} label="Mark it done" working="Marking it done."
                    className={can.start ? "" : "dz-button--primary"}
                    onPress={() => act("done", () =>
                        api.post(`/api/v1/tickets/${item.ticket_id}/done`),
                    "Marked done. The person who assigned it has been told.")}
                />

                <Act
                    right="reopen" can={can} why={why} busy={busy} doing="reopen"
                    icon={FiRotateCcw} label="Reopen" working="Reopening."
                    onPress={() => act("reopen", () =>
                        api.post(`/api/v1/tickets/${item.ticket_id}/reopen`),
                    "Reopened. It is back to Open until they start it again.")}
                />

                <Act
                    right="changeEta" can={can} why={why} busy={busy}
                    icon={FiEdit2} label={hasEta(item) ? "Change the ETA" : "Set an ETA"} expanded={etaOpen}
                    onPress={() => { setEtaOpen((was) => !was); setHandOpen(false); setCancelOpen(false); }}
                />

                <Act
                    right="handOn" can={can} why={why} busy={busy}
                    icon={FiUserPlus} label="Hand the work on" expanded={handOpen}
                    onPress={() => { setHandOpen((was) => !was); setEtaOpen(false); setCancelOpen(false); }}
                />

                <Act
                    right="requestCancel" can={can} why={why} busy={busy}
                    icon={FiSlash} label="Ask to cancel" expanded={cancelOpen}
                    className="dz-button--quiet"
                    onPress={() => { setCancelOpen((was) => !was); setEtaOpen(false); setHandOpen(false); }}
                />

                <Act
                    right="answerCancel" can={can} why={why} busy={busy} doing="accept"
                    icon={FiSlash} label="Accept the cancel" working="Cancelling."
                    className="dz-button--primary"
                    onPress={() => act("accept", () =>
                        api.post(`/api/v1/tickets/${item.ticket_id}/cancel/answer`, { accept: true }),
                    "Cancelled. A cancelled task is finished.")}
                />

                {can.answerCancel && (
                    <button
                        type="button"
                        className="dz-button"
                        disabled={Boolean(busy)}
                        onClick={() => act("decline", () =>
                            api.post(`/api/v1/tickets/${item.ticket_id}/cancel/answer`, { accept: false }),
                        "Declined. The task carries on and they have been told.")}
                    >
                        <FiCornerUpLeft aria-hidden="true" />
                        {busy === "decline" ? "Declining." : "Decline, keep working"}
                    </button>
                )}
            </div>

            {/* WHY THE REASON IS SHOWN HERE AND NOT IN THE NOTIFICATION. The
                person being asked to stop needs to read it before they
                answer, and this is the screen they answer on. It is never in
                an email. */}
            {waiting && item.cancel_reason && (
                <p className="dz-tkt-reason">
                    <span className="dz-tkt-note">
                        Why {item.cancel_asked_by ? item.cancel_asked_by.name : "they"} asked
                    </span>
                    {item.cancel_reason}
                </p>
            )}

            {etaOpen && (
                <EtaForm
                    item={item}
                    busy={busy}
                    onClose={() => setEtaOpen(false)}
                    onSave={(etaMs, zone) => act("eta", async () => {
                        const data = await api.patch(
                            `/api/v1/tickets/${item.ticket_id}/eta`,
                            { eta_ms: etaMs, eta_zone: zone }
                        );
                        setEtaOpen(false);
                        return data;
                    }, etaMs === null
                        ? "The ETA is off. This one has no deadline now."
                        : "ETA saved. Both of you have been told.")}
                />
            )}

            {handOpen && (
                <HandOnForm
                    item={item}
                    busy={busy}
                    onClose={() => setHandOpen(false)}
                    onSave={(workerKey) => act("hand", async () => {
                        const data = await api.post(
                            `/api/v1/tickets/${item.ticket_id}/worker`,
                            { worker_key: workerKey }
                        );
                        setHandOpen(false);
                        return data;
                    // The NEW worker's name, read off the answer rather
                    // than guessed from the dropdown: the server is the one
                    // that decides who ended up on the task.
                    }, (data) => {
                        const to = data && data.ticket && data.ticket.worker
                            ? data.ticket.worker.name : "them";
                        return `Handed to ${to}. The task is still yours, and they have been told.`;
                    })}
                />
            )}

            {cancelOpen && (
                <CancelForm
                    item={item}
                    busy={busy}
                    onClose={() => setCancelOpen(false)}
                    onSave={(reason) => act("ask", async () => {
                        const data = await api.post(
                            `/api/v1/tickets/${item.ticket_id}/cancel`,
                            { reason }
                        );
                        setCancelOpen(false);
                        return data;
                    }, "Asked. It is with the other person now, and they decide.")}
                />
            )}

            {/* The panel refreshes itself after anything it did; this is the
                way back if a socket update arrived while a form was open. */}
            {busy === "" && null}
            {onDone && null}
        </section>
    );
}

// The assigner sets, moves or takes off the ETA, in their own zone. Opens on
// the current one so a small change is a small edit, not a retype. A task
// with no ETA opens empty: handover 038 made the deadline optional, so this
// form is the only place a task ever gets one.
function EtaForm({ item, busy, onClose, onSave }) {
    const had = hasEta(item);
    const at = new Date(Number(had ? item.eta_ms : Date.now()));
    const pad = (n) => String(n).padStart(2, "0");
    const [date, setDate] = useState(
        had ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` : ""
    );
    const [time, setTime] = useState(had ? `${pad(at.getHours())}:${pad(at.getMinutes())}` : "");

    const etaMs = useMemo(() => {
        if (!date || !time) return null;
        const ms = new Date(`${date}T${time}`).getTime();
        return Number.isFinite(ms) ? ms : null;
    }, [date, time]);

    // AN ETA IN THE PAST IS NOT AN ETA. The calendar will not offer a day
    // that has gone, and a time that has gone today is refused in words,
    // because a date can still be typed into the box by hand.
    const missing = !date ? "Pick a date"
        : !time ? "Pick a time"
            : etaMs === null ? "That is not a date and time"
                : date < deviceDay() ? "That day has already gone. Pick today or later"
                    : etaMs <= Date.now() ? "That time has already gone today. Pick a later time"
                        : (had && etaMs === Number(item.eta_ms)) ? "That is the ETA it already has"
                            : "";

    return (
        <div className="dz-tkt-inline-form">
            <div className="dz-tkt-eta-fields">
                <DateField
                    label={had ? "New ETA date" : "ETA date"}
                    value={date}
                    onChange={setDate}
                    min={deviceDay()}
                    fieldClassName="dz-tkt-field"
                    labelClassName=""
                    inputClassName=""
                />
                <DateField
                    type="time"
                    label={had ? "New ETA time" : "ETA time"}
                    value={time}
                    onChange={setTime}
                    fieldClassName="dz-tkt-field"
                    labelClassName=""
                    inputClassName=""
                />
            </div>
            <p className="dz-tkt-note">
                {etaMs === null
                    ? `You are setting it in ${deviceZone()}.`
                    : `${whenWithZone(etaMs)} for you. Both of you will be told.`}
            </p>
            <div className="dz-tkt-inline-foot">
                <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                    Cancel
                </button>
                {/* ANYTHING YOU CAN SET YOU CAN TAKE OFF AGAIN. A task given
                    a deadline by mistake goes back to having none, rather
                    than carrying a date somebody invented to clear a form. */}
                {had && (
                    <button
                        type="button"
                        className="dz-button dz-button--quiet"
                        disabled={Boolean(busy)}
                        onClick={() => onSave(null, null)}
                        title="Leave this task with no deadline"
                    >
                        {busy === "eta" ? "Saving." : "Take the ETA off"}
                    </button>
                )}
                <button
                    type="button"
                    className="dz-button dz-button--primary"
                    disabled={Boolean(missing) || Boolean(busy)}
                    title={missing || undefined}
                    onClick={() => onSave(etaMs, deviceZone())}
                >
                    {busy === "eta"
                        ? "Saving."
                        : (missing || (had ? "Save the new ETA" : "Set the ETA"))}
                </button>
            </div>
        </div>
    );
}

// The owner hands the work on. The people offered are everybody the OWNER
// shares a workspace with, which is sir's answer 6, and the server checks
// the same thing again.
function HandOnForm({ item, busy, onClose, onSave }) {
    const [people, setPeople] = useState([]);
    const [workerKey, setWorkerKey] = useState("");
    const [trouble, setTrouble] = useState("");

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                // ASKED OF THE TASK, NOT OF A WORKSPACE. Sir's answer 6 is
                // everybody who shares a workspace with the OWNER, which can
                // be wider than this task's own workspace, and the server is
                // the only thing that knows the whole set.
                const data = await api.get(`/api/v1/tickets/${item.ticket_id}/people`);
                if (!alive) return;
                setPeople(Array.isArray(data.people) ? data.people : []);
            } catch (e) {
                if (alive) setTrouble(e.message || "Could not load the people here.");
            }
        })();
        return () => { alive = false; };
    }, [item.ticket_id]);

    const missing = !workerKey ? "Pick who is taking it on" : "";

    return (
        <div className="dz-tkt-inline-form">
            {trouble && <p className="dz-tkt-trouble" role="alert">{trouble}</p>}
            <label className="dz-tkt-field">
                <span>Who is taking the work on</span>
                <select value={workerKey} onChange={(e) => setWorkerKey(e.target.value)}>
                    <option value="">Pick a person</option>
                    {people.map((p) => (
                        <option key={p.member_key} value={p.member_key}>
                            {p.name} - {p.side}
                        </option>
                    ))}
                </select>
            </label>
            <p className="dz-tkt-note">
                The task stays yours. Handing the work over changes who is doing
                it and nothing else.
            </p>
            <div className="dz-tkt-inline-foot">
                <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="dz-button dz-button--primary"
                    disabled={Boolean(missing) || Boolean(busy)}
                    title={missing || undefined}
                    onClick={() => onSave(workerKey)}
                >
                    {busy === "hand" ? "Handing it on." : (missing || "Hand the work on")}
                </button>
            </div>
        </div>
    );
}

// The assigner asks. A reason is required: asking somebody to stop work with
// no reason is an instruction with the word request on it.
function CancelForm({ item, busy, onClose, onSave }) {
    const [reason, setReason] = useState("");
    const missing = !reason.trim() ? "Say why it should be cancelled" : "";

    return (
        <div className="dz-tkt-inline-form">
            <label className="dz-tkt-field">
                <span>Why it should be cancelled</span>
                <textarea
                    value={reason}
                    maxLength={1000}
                    rows={2}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="They will read this before they answer."
                />
            </label>
            <p className="dz-tkt-note">
                You are asking, not cancelling.
                {" "}
                {item && item.i_am && item.i_am.assigner && item.owner
                    ? `${item.owner.name} accepts or declines`
                    : item && item.assigner
                        ? `${item.assigner.name} accepts or declines`
                        : "The other person accepts or declines"}
                , and a declined request leaves the task exactly where it is.
            </p>
            <div className="dz-tkt-inline-foot">
                <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="dz-button dz-button--primary"
                    disabled={Boolean(missing) || Boolean(busy)}
                    title={missing || undefined}
                    onClick={() => onSave(reason.trim())}
                >
                    {busy === "ask" ? "Asking." : (missing || "Ask to cancel")}
                </button>
            </div>
        </div>
    );
}

// ── The comment thread ───────────────────────────────────────────────────
//
// Visible to the same people as the task and NEVER IN AN EMAIL. A task whose
// thread mailed everybody would be a task nobody could discuss.
//
// Anything a person can write they can edit and remove, which is CLAUDE.md,
// and only their own. A removed comment keeps its place and loses its words:
// the thread is a record, and a gap in it reads as if nothing was ever said.
function TicketComments({ ticketId, comments, canComment, onChanged }) {
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");
    const [editing, setEditing] = useState(null);
    const [draft, setDraft] = useState("");

    const run = async (work) => {
        setBusy(true);
        setTrouble("");
        try {
            const data = await work();
            if (data && data.comments) onChanged(data.comments);
        } catch (e) {
            setTrouble(e.message || "Could not do that.");
        } finally {
            setBusy(false);
        }
    };

    const add = async (e) => {
        e.preventDefault();
        if (!body.trim() || busy) return;
        const said = body.trim();
        await run(async () => {
            const data = await api.post(`/api/v1/tickets/${ticketId}/comments`, { body: said });
            setBody("");
            return data;
        });
    };

    return (
        <section className="dz-tkt-panel dz-tkt-thread">
            <h3 className="dz-tkt-panel-title">
                Comments{comments.length ? ` (${comments.filter((c) => !c.deleted).length})` : ""}
            </h3>

            {trouble && <p className="dz-tkt-trouble" role="alert">{trouble}</p>}

            {comments.length === 0 && (
                <p className="dz-tkt-note">
                    Nothing said yet. Only the people on this task can read these.
                </p>
            )}

            <ol className="dz-tkt-comments">
                {comments.map((c) => (
                    <li key={c.ticket_comment_id} className={`dz-tkt-comment${c.deleted ? " is-gone" : ""}`}>
                        <div className="dz-tkt-comment-head">
                            <span className="dz-tkt-comment-who">
                                {c.author.name}{c.is_mine ? " (you)" : ""}
                            </span>
                            <span className="dz-tkt-comment-when">{whenWithZone(c.created_ms)}</span>
                            {c.edited && !c.deleted && (
                                <span className="dz-tkt-note">edited</span>
                            )}
                        </div>

                        {c.deleted ? (
                            <p className="dz-tkt-comment-body">Comment removed</p>
                        ) : editing === c.ticket_comment_id ? (
                            <div className="dz-tkt-inline-form">
                                <textarea
                                    value={draft}
                                    maxLength={4000}
                                    rows={2}
                                    onChange={(e) => setDraft(e.target.value)}
                                />
                                <div className="dz-tkt-inline-foot">
                                    <button
                                        type="button"
                                        className="dz-button dz-button--quiet"
                                        onClick={() => setEditing(null)}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="dz-button dz-button--primary"
                                        disabled={!draft.trim() || busy}
                                        title={!draft.trim() ? "Write something" : undefined}
                                        onClick={() => run(async () => {
                                            const data = await api.patch(
                                                `/api/v1/tickets/${ticketId}/comments/${c.ticket_comment_id}`,
                                                { body: draft.trim() }
                                            );
                                            setEditing(null);
                                            return data;
                                        })}
                                    >
                                        {!draft.trim() ? "Write something" : "Save"}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <p className="dz-tkt-comment-body">{c.body}</p>
                        )}

                        {/* THE FACES. Drawn under the words, as they are in
                            the chat, and pressing one you already left takes
                            it off. A removed comment carries none: the words
                            are gone and a row of reactions under nothing is
                            a reaction to a blank. */}
                        {!c.deleted && Array.isArray(c.reactions) && c.reactions.length > 0 && (
                            <div className="dz-reactions">
                                {c.reactions.map((r) => (
                                    <button
                                        type="button"
                                        key={r.emoji}
                                        className={`dz-reaction${r.mine ? " is-mine" : ""}`}
                                        disabled={!canComment || busy}
                                        onClick={() => run(() => api.post(
                                            `/api/v1/tickets/${ticketId}/comments/${c.ticket_comment_id}/reactions`,
                                            { emoji: r.emoji }
                                        ))}
                                        title={r.mine ? "Take your reaction off" : "React"}
                                    >
                                        <span aria-hidden="true">{r.emoji}</span>
                                        <span>{r.count}</span>
                                    </button>
                                ))}
                            </div>
                        )}

                        {!c.deleted && canComment && editing !== c.ticket_comment_id && (
                            <div className="dz-tkt-quick">
                                {QUICK.map((emoji) => (
                                    <button
                                        type="button"
                                        key={emoji}
                                        className="dz-tkt-quick-one"
                                        disabled={busy}
                                        onClick={() => run(() => api.post(
                                            `/api/v1/tickets/${ticketId}/comments/${c.ticket_comment_id}/reactions`,
                                            { emoji }
                                        ))}
                                        title={`React ${emoji}`}
                                    >
                                        <span aria-hidden="true">{emoji}</span>
                                        <span className="dz-visually-hidden">React {emoji}</span>
                                    </button>
                                ))}
                            </div>
                        )}

                        {c.is_mine && !c.deleted && editing !== c.ticket_comment_id && (
                            <div className="dz-tkt-comment-tools">
                                <button
                                    type="button"
                                    className="dz-tkt-link"
                                    onClick={() => { setEditing(c.ticket_comment_id); setDraft(c.body); }}
                                    title="Edit what you wrote"
                                >
                                    <FiEdit2 aria-hidden="true" /> Edit
                                </button>
                                <button
                                    type="button"
                                    className="dz-tkt-link"
                                    disabled={busy}
                                    onClick={() => run(() => api.del(
                                        `/api/v1/tickets/${ticketId}/comments/${c.ticket_comment_id}`
                                    ))}
                                    title="Remove what you wrote"
                                >
                                    <FiTrash2 aria-hidden="true" /> Remove
                                </button>
                            </div>
                        )}
                    </li>
                ))}
            </ol>

            {/* THE BOX IS AS WIDE AS THE THREAD AND THE BUTTON SITS UNDER
                IT. It used to be a textarea and a button side by side in a
                240 pixel column, which left room for about three words and
                a button that wrapped onto four lines. */}
            {canComment ? (
                <form className="dz-tkt-comment-form" onSubmit={add}>
                    <textarea
                        value={body}
                        maxLength={4000}
                        rows={3}
                        onChange={(e) => setBody(e.target.value)}
                        placeholder="Add a comment. Only the people on this task can read it."
                    />
                    <div className="dz-tkt-comment-foot">
                        <span className="dz-tkt-note">
                            {body.length > 3600
                                ? `${4000 - body.length} characters left`
                                : "Only the people on this task can read these."}
                        </span>
                        <button
                            type="submit"
                            className="dz-button dz-button--primary"
                            disabled={!body.trim() || busy}
                            title={!body.trim() ? "Write something first" : undefined}
                        >
                            {busy ? "Sending." : (!body.trim() ? "Write something first" : "Comment")}
                        </button>
                    </div>
                </form>
            ) : (
                <p className="dz-tkt-note">Only the people on a task can comment on it.</p>
            )}
        </section>
    );
}

// ── New task ─────────────────────────────────────────────────────────────
// Title, who it is for, and an ETA if it needs one. NO DEFAULT ETA:
// correction 1 killed Today EOD, Tomorrow EOD and the 6:30 PM setting before
// any of them were built, and a prefilled date would quietly put one back.
//
// NO DESCRIPTION BOX. Pavithran, 29 December: a task has comments, and a
// description is a comment nobody can answer. Tasks made before today keep
// theirs and the panel still shows it; nothing new is given one.
//
// Who it is for is everybody the viewer shares a live workspace with, read
// from the workspace routes rather than from a list of its own, so the
// people here are exactly the people the New chat dialog offers and the
// server's own check at the door cannot disagree with the picker.
// `wantOwner` arrives from an older link that named a person: the member key
// of the person on the other side of a DM, already chosen. Assign as task in
// the chat no longer comes here at all - it makes the task where you typed
// it - and this form is for the task somebody sits down to write.
function NewTask({ onClose, onCreated, wantOwner }) {
    const [workspaces, setWorkspaces] = useState([]);
    const [people, setPeople] = useState([]);
    const [teamId, setTeamId] = useState(null);

    const [title, setTitle] = useState("");
    const [ownerKey, setOwnerKey] = useState("");
    const [date, setDate] = useState("");
    const [time, setTime] = useState("");

    const [saving, setSaving] = useState(false);
    const [trouble, setTrouble] = useState("");
    const firstField = useRef(null);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const data = await api.get("/api/v1/workspaces");
                if (!alive) return;
                const list = Array.isArray(data.workspaces) ? data.workspaces : [];
                setWorkspaces(list);
                if (list.length) setTeamId(list[0].team_id);
            } catch (e) {
                if (alive) setTrouble(e.message || "Could not load your workspaces.");
            }
        })();
        return () => { alive = false; };
    }, []);

    useEffect(() => {
        if (!teamId) { setPeople([]); return undefined; }
        let alive = true;
        (async () => {
            try {
                const data = await api.get(`/api/v1/workspaces/${teamId}/members`);
                if (!alive) return;
                const list = (Array.isArray(data.members) ? data.members : [])
                    .filter((p) => !p.is_me);
                setPeople(list);
                // A person picked in one workspace who is not in the next is
                // cleared rather than quietly sent to the server to be
                // refused.
                setOwnerKey((k) => {
                    // The person Assign as task named wins, if they are
                    // here. Otherwise a person picked in one workspace who
                    // is not in the next is cleared rather than quietly sent
                    // to the server to be refused.
                    if (wantOwner && list.some((p) => p.member_key === wantOwner)) {
                        return wantOwner;
                    }
                    return list.some((p) => p.member_key === k) ? k : "";
                });
            } catch (e) {
                if (alive) setTrouble(e.message || "Could not load the people here.");
            }
        })();
        return () => { alive = false; };
    }, [teamId, wantOwner]);

    // ── THE WORKSPACE THAT PERSON IS IN ──────────────────────────────────
    //
    // Assign as task names a person, not a workspace, and the form is keyed
    // on a workspace. Somebody in two workspaces has a DM in one of them and
    // the form may well have opened on the other, where that person is not
    // in the list at all and the picker would sit empty with the right name
    // nowhere in it.
    //
    // So the workspaces are asked, in order, until one of them has them. It
    // is a request per workspace and almost everybody has one; the
    // alternative is a picker that silently drops the person the whole
    // dropdown was for.
    useEffect(() => {
        if (!wantOwner || workspaces.length < 2) return undefined;
        let alive = true;
        (async () => {
            for (const w of workspaces) {
                try {
                    // eslint-disable-next-line no-await-in-loop
                    const data = await api.get(`/api/v1/workspaces/${w.team_id}/members`);
                    if (!alive) return;
                    const members = Array.isArray(data.members) ? data.members : [];
                    if (members.some((p) => p.member_key === wantOwner)) {
                        setTeamId(w.team_id);
                        return;
                    }
                } catch (e) {
                    // A workspace that will not answer is skipped. The
                    // picker still works, it just opens where it opened.
                }
            }
        })();
        return () => { alive = false; };
    }, [wantOwner, workspaces]);

    useEffect(() => { if (firstField.current) firstField.current.focus(); }, []);

    // The ETA as a moment, read off the two boxes in the browser's own zone,
    // which is exactly what correction 2 asks for: typed in the zone of the
    // laptop of whoever sets it.
    const etaMs = useMemo(() => {
        if (!date || !time) return null;
        const at = new Date(`${date}T${time}`);
        const ms = at.getTime();
        return Number.isFinite(ms) ? ms : null;
    }, [date, time]);

    // One place that decides whether Create can be pressed, and the same
    // place that says what is missing. CLAUDE.md: a disabled button says
    // what it is waiting for.
    const missing = (() => {
        if (!title.trim()) return "Give the task a title";
        if (!ownerKey) return "Pick who it is for";
        // THE ETA IS OPTIONAL, and the two boxes are one answer: a date with
        // no time, or a time with no date, is half an answer rather than
        // none, so it is still refused.
        if (!date && !time) return "";
        if (!date) return "Pick an ETA date, or clear the time";
        if (!time) return "Pick an ETA time, or clear the date";
        if (etaMs === null) return "That ETA is not a date and time";
        // Same rule as Change ETA and Send later: no day that has gone, and
        // no time today that has gone.
        if (date < deviceDay()) return "That day has already gone. Pick today or later";
        if (etaMs <= Date.now()) return "That time has already gone today. Pick a later time";
        return "";
    })();

    const submit = async (e) => {
        e.preventDefault();
        if (missing || saving) return;

        // ARE YOU SURE. Pavithran, 29 December. Assigning is the one action
        // on this page that puts a person's name against a piece of work,
        // and the question names them and repeats the title, so a wrong
        // person picked in a dropdown is caught here rather than by them.
        const who = people.find((p) => p.member_key === ownerKey);
        const yes = await dzConfirm({
            title: `Assign this task to ${who ? who.name : "them"}?`,
            message: `"${title.trim()}"`
                + (etaMs === null
                    ? " has no deadline. They are told, and you can set an ETA afterwards."
                    : ` is due ${whenWithZone(etaMs)}. They are told straight away.`),
            confirmLabel: "Assign the task",
        });
        if (!yes) return;

        setSaving(true);
        setTrouble("");
        try {
            const data = await api.post("/api/v1/tickets", {
                title: title.trim(),
                owner_key: ownerKey,
                // No boxes filled, no deadline. Handover 038.
                eta_ms: etaMs,
                eta_zone: etaMs === null ? null : deviceZone(),
            });
            onCreated(data && data.ticket);
        } catch (err) {
            setTrouble(err.message || "Could not assign that task.");
            setSaving(false);
        }
    };

    return (
        <form className="dz-tkt-new-form" onSubmit={submit}>
            <div className="dz-tkt-new-head">
                <h2>New task</h2>
                <button type="button" className="dz-tkt-close" onClick={onClose} title="Close">
                    <FiX aria-hidden="true" /> Close
                </button>
            </div>

            {trouble && <p className="dz-tkt-trouble" role="alert">{trouble}</p>}

            {workspaces.length > 1 && (
                <label className="dz-tkt-field">
                    <span>Workspace</span>
                    <select
                        value={teamId || ""}
                        onChange={(e) => setTeamId(Number(e.target.value))}
                    >
                        {workspaces.map((w) => (
                            <option key={w.team_id} value={w.team_id}>{w.label}</option>
                        ))}
                    </select>
                </label>
            )}

            <label className="dz-tkt-field">
                <span>Title</span>
                <input
                    ref={firstField}
                    type="text"
                    value={title}
                    maxLength={200}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="What needs doing"
                />
            </label>

            <label className="dz-tkt-field">
                <span>Who it is for</span>
                <select value={ownerKey} onChange={(e) => setOwnerKey(e.target.value)}>
                    <option value="">Pick a person</option>
                    {people.map((p) => (
                        <option key={p.member_key} value={p.member_key}>
                            {p.name} - {p.side}
                        </option>
                    ))}
                </select>
                {people.length === 0 && teamId && (
                    <span className="dz-tkt-note">
                        Nobody else is in this workspace yet.
                    </span>
                )}
            </label>

            <div className="dz-tkt-eta-fields">
                <DateField
                    label="ETA date (optional)"
                    value={date}
                    onChange={setDate}
                    min={deviceDay()}
                    fieldClassName="dz-tkt-field"
                    labelClassName=""
                    inputClassName=""
                />
                <DateField
                    type="time"
                    label="ETA time (optional)"
                    value={time}
                    onChange={setTime}
                    fieldClassName="dz-tkt-field"
                    labelClassName=""
                    inputClassName=""
                />
            </div>
            <p className="dz-tkt-note dz-tkt-eta-note">
                {etaMs === null
                    ? `Leave both empty and the task has no deadline. Fill them and you are setting it in ${deviceZone()}.`
                    : `${whenWithZone(etaMs)} for you. Everybody else reads it in their own zone.`}
            </p>

            <div className="dz-tkt-new-foot">
                <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>Cancel</button>
                <button
                    type="submit"
                    className="dz-button dz-button--primary"
                    disabled={Boolean(missing) || saving}
                    title={missing || undefined}
                >
                    <FiCheckSquare aria-hidden="true" />
                    {saving ? "Assigning." : (missing || "Assign task")}
                </button>
            </div>
        </form>
    );
}
