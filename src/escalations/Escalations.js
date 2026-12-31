// The Escalations screen, built to F1 page 5 and, for an admin, F2 page 2.
//
// ONE SCREEN, NOT TWO. The frozen set draws a list for everybody and a
// detail page for admins, and they hold the same escalation: the same
// status, the same clock, the same timeline. Two screens would mean two
// places to get the wording of "5h 48m open" right. So the list is the
// screen, an item opens underneath itself, and what an admin additionally
// sees inside it - acknowledge, owner, resolve, the internal notes - is
// drawn from `can.administer`, which the SERVER answered.
//
// Nothing here is a permission. Every one of those buttons calls a route
// that re-derives the role from the directory, and an admin button drawn
// for somebody who is not one would get a 403 and nothing else.
//
// THE CLOCK TICKS ON THE SERVER. minutes_open, minutes_to_acknowledge and
// minutes_to_resolve all arrive worked out, so the list and the detail
// cannot disagree about an age, and a tab left open overnight does not
// slowly start lying. It is refreshed when the socket says something moved.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
    FiAlertTriangle, FiCheck, FiCheckCircle, FiClock, FiCornerUpLeft,
    FiMessageSquare, FiPlus, FiRotateCcw, FiTrash2, FiUser, FiX,
} from "react-icons/fi";
import { api } from "../api";
import { useSession } from "../session";
import { getSocket, onSetupChanged } from "../realtime";
import followTheRow from "../utils/followTheRow";
import useRefetchOnFocus from "../utils/useRefetchOnFocus";
import Dropdown from "../chat/Dropdown";
import useEscapeToClose from "../utils/useEscapeToClose";
import "./Escalations.css";
import { whenExact } from "../utils/when";

const FILTERS = [
    { value: "all", label: "All" },
    { value: "open", label: "Open" },
    { value: "acknowledged", label: "Acknowledged" },
    { value: "resolved", label: "Resolved" },
];

// "5h 48m", "42 min", "2 days". Written out rather than left as a number,
// because "348" beside a word is the kind of thing somebody reads as a case
// number at a glance.
export function spell(minutes) {
    if (minutes === null || minutes === undefined) return "";
    const m = Math.max(0, Math.round(minutes));
    if (m < 60) return `${m} min`;
    const days = Math.floor(m / 1440);
    if (days >= 1) {
        const hours = Math.round((m - days * 1440) / 60);
        return hours ? `${days}d ${hours}h` : `${days}d`;
    }
    const hours = Math.floor(m / 60);
    return `${hours}h ${String(m % 60).padStart(2, "0")}m`;
}

// How somebody came to be on an escalation, in words rather than in the
// enum's own. "manager" on its own reads as a job title.
const REASON_WORD = {
    always: "always included",
    picked: "sent to them",
    manager: "their manager",
    raiser: "raised it",
};

// How long the "it moved" line stays. The same nine seconds the Tickets
// page uses, so the two pages do not feel like two products.
const TOLD_MS = 9000;

const STATUS_WORD = {
    open: "Open",
    acknowledged: "Acknowledged",
    resolved: "Resolved",
};

export default function Escalations() {
    const navigate = useNavigate();
    const { data } = useSession();
    const [params, setParams] = useSearchParams();

    const status = FILTERS.some((f) => f.value === params.get("status"))
        ? params.get("status")
        : "all";
    const openId = params.get("open") ? Number(params.get("open")) : null;

    const [list, setList] = useState([]);
    const [counts, setCounts] = useState({ all: 0, open: 0, acknowledged: 0, resolved: 0 });
    const [administer, setAdminister] = useState(false);
    const [loading, setLoading] = useState(true);
    const [trouble, setTrouble] = useState("");
    // "ESC-0004 is acknowledged now", at the top of the list, for nine
    // seconds. Said because the tab moved underneath somebody, and a tab
    // that moves without a word is the same surprise in the other
    // direction.
    // { text, tone }. The tone is "done" for a resolution, which is the
    // one move on this page that is good news, and the line goes green
    // for it. Pavithran, 31 December. Everything else keeps the orange,
    // which is the colour of "something changed", not of "well done".
    const [told, setTold] = useState(null);
    // THE RAISE FORM IS BEHIND A BUTTON AGAIN. Pavithran, 31 December,
    // approved for the demo and to be confirmed with sir, because F1 page
    // 5 draws the form as a card that is always open down the right hand
    // side. The reason for the change: it is the only form in dChat that
    // is always on screen, it takes a third of the width away from the
    // list people come here to read, and on a narrow screen it pushed the
    // one open escalation out of sight. A button in the top right is what
    // Tickets does with New task, and it is what every other "make a new
    // thing" in dChat does.
    const [raising, setRaising] = useState(false);


    // THE OPEN CARD HAS TO MOVE AS WELL. The socket used to reload only the
    // list, so a client sitting on an open escalation watched its header
    // change to "Resolved in 5 min" while the timeline underneath still
    // said "Waiting for acknowledgement", the resolution never appeared,
    // and "Withdraw it" was still offered on something already closed.
    // Every viewer gets the whole card again, not the parts the list knows.
    const [pulse, setPulse] = useState(0);

    const load = useCallback(async () => {
        try {
            const search = new URLSearchParams();
            if (status !== "all") search.set("status", status);
            const answer = await api.get(`/api/v1/escalations?${search.toString()}`);
            const rows = answer.escalations || [];
            setList(rows);
            setCounts(answer.counts || { all: 0, open: 0, acknowledged: 0, resolved: 0 });
            setAdminister(Boolean(answer.can && answer.can.administer));
            setTrouble("");
            // Handed back so the caller can see whether the row it just
            // acted on is still in this list. See followTheRow.
            return rows;
        } catch (e) {
            setTrouble(e.message);
            return null;
        } finally {
            setLoading(false);
        }
    }, [status]);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        if (!told) return undefined;
        const timer = setTimeout(() => setTold(null), TOLD_MS);
        return () => clearTimeout(timer);
    }, [told]);

    // The backup, for a tab that was asleep or a socket that dropped while
    // the laptop had its lid shut.
    useRefetchOnFocus(() => load());

    // Something moved. The server is the only thing that knows what the new
    // state is, so the event is a nudge to ask rather than a payload to
    // believe: an event carrying a status would be a second source of truth
    // and would race with whatever this tab did a moment ago.
    useEffect(() => {
        const socket = getSocket();
        if (!socket) return undefined;
        const again = () => { load(); setPulse((n) => n + 1); };
        socket.on("escalation:new", again);
        socket.on("escalation:updated", again);
        return () => {
            socket.off("escalation:new", again);
            socket.off("escalation:updated", again);
        };
    }, [load]);

    const change = (key, value) => {
        const next = new URLSearchParams(params);
        if (!value || value === "all") next.delete(key);
        else next.set(key, String(value));
        setParams(next, { replace: true });
    };

    // ── THE ROW YOU JUST ACTED ON DOES NOT GET TO VANISH ─────────────────
    //
    // Acknowledge an escalation while standing on the Open chip and it is
    // not an open escalation any more, so the list it was in is the one
    // list it cannot be in. It used to disappear, the card closed with it
    // and the page said "Nothing is open right now", which reads as
    // "deleted". The tab follows the row instead, the card stays open, and
    // a withdrawal - the one case where it really has gone - says so.
    // The rule itself is in src/utils/followTheRow.js.
    const afterAct = async (moved) => {
        const rows = await load();
        if (!moved || !Array.isArray(rows)) return;

        const { move, gone } = followTheRow({
            filter: status,
            stillThere: rows.some((e) => e.escalation_id === moved.id),
            nextStatus: moved.status,
            known: FILTERS.map((f) => f.value),
        });

        const next = new URLSearchParams(params);
        if (move) {
            setTold({
                text: `${moved.reference} is ${STATUS_WORD[move].toLowerCase()} now, so you are looking at ${STATUS_WORD[move]}.`,
                tone: move === "resolved" ? "done" : "",
            });
            // The card is left open on purpose: `open` is untouched.
            next.set("status", move);
            setParams(next, { replace: true });
        } else if (gone) {
            setTold({ text: `${moved.reference} was withdrawn, so it is off every list.`, tone: "" });
            next.delete("open");
            setParams(next, { replace: true });
        }
    };

    return (
        <div className="dz-page dz-esc">
            <header className="dz-page-head dz-esc-head">
                <div>
                    <h1 className="dz-page-title">Escalations</h1>
                    {/* SAID ONCE ON THE PAGE. "Dolluz leadership is told"
                        used to appear here, again in the card, and again
                        under the form. Three times is not three
                        reassurances, it is noise, and the one that counts
                        is the one next to the button that does it. */}
                    <p className="dz-page-summary">
                        Raise an issue straight to Dolluz leadership and follow it to
                        closure. Every update appears here.
                    </p>
                </div>
                <button
                    type="button"
                    className="dz-button dz-button--primary dz-esc-new"
                    onClick={() => setRaising(true)}
                    title={raising ? "The form is already open" : "Raise an escalation"}
                    disabled={raising}
                >
                    <FiPlus aria-hidden="true" /> Raise escalation
                </button>
            </header>

            {/* THE FORM OPENS ABOVE THE LIST, full width, the way the
                New task form does on Tickets. It comes first in the
                markup as well as on the screen, so the tab key and a
                screen reader reach it in the order it is read. */}
            {raising && (
                <RaiseForm
                    viewer={data && data.viewer}
                    onClose={() => setRaising(false)}
                    onDone={(made) => {
                        setRaising(false);
                        change("open", made.escalation_id);
                        load();
                    }}
                />
            )}

            <div className="dz-esc-layout">
                <div className="dz-esc-main">
                    <div className="dz-chips" role="group" aria-label="Status">
                        {FILTERS.map((f) => (
                            <button
                                key={f.value}
                                type="button"
                                className={`dz-chip${status === f.value ? " is-on" : ""}`}
                                aria-pressed={status === f.value}
                                onClick={() => change("status", f.value)}
                            >
                                {f.label} {counts[f.value] || 0}
                            </button>
                        ))}
                    </div>

                    {told && (
                        <p
                            className={`dz-esc-told${told.tone === "done" ? " is-done" : ""}`}
                            role="status"
                        >
                            <FiCheckCircle aria-hidden="true" /> {told.text}
                        </p>
                    )}

                    {trouble && (
                        <p className="dz-esc-trouble" role="status">
                            <FiAlertTriangle aria-hidden="true" /> {trouble}
                        </p>
                    )}

                    {loading && <p className="dz-esc-empty">Loading escalations.</p>}

                    {!loading && list.length === 0 && (
                        <p className="dz-esc-empty">
                            {status === "all"
                                ? "Nothing has been escalated yet. Press Raise escalation to raise the first one."
                                : `Nothing is ${STATUS_WORD[status].toLowerCase()} right now.`}
                        </p>
                    )}

                    <ul className="dz-esc-list">
                        {list.map((item) => (
                            <Item
                                key={item.escalation_id}
                                item={item}
                                open={openId === item.escalation_id}
                                administer={administer}
                                pulse={pulse}
                                onToggle={() =>
                                    change("open", openId === item.escalation_id ? null : item.escalation_id)}
                                onChanged={afterAct}
                                onOpenChat={() => {
                                    if (!item.conversation_id) return;
                                    navigate(
                                        `/chats/${item.conversation_id}` +
                                        (item.message_id ? `?m=${item.message_id}` : "")
                                    );
                                }}
                            />
                        ))}
                    </ul>
                </div>
            </div>
        </div>
    );
}

// ── One row, which opens into the detail ─────────────────────────────────

function Item({ item, open, administer, pulse, onToggle, onChanged, onOpenChat }) {
    return (
        <li className={`dz-esc-item${open ? " is-open" : ""} is-${item.status}`}>
            <button type="button" className="dz-esc-row" onClick={onToggle} aria-expanded={open}>
                <span className="dz-esc-ref">{item.reference}</span>
                <span className="dz-esc-title">{item.title}</span>
                <span className={`dz-esc-state dz-esc-state--${item.status}`}>
                    {STATUS_WORD[item.status]}
                    {item.status === "resolved"
                        ? ` in ${spell(item.minutes_to_resolve)}`
                        : ` - ${spell(item.minutes_open)}`}
                </span>
                {item.urgency === "urgent" && item.status !== "resolved" && (
                    <span className="dz-esc-urgent">Urgent</span>
                )}
                {/* WHO IT IS FOR, on the row. Team is left unmarked on
                    purpose: it is what nearly every escalation is, and a
                    badge on the ordinary case is a badge nobody reads.
                    The two that change the reach say so. */}
                {item.scope === "general" && (
                    /* "Everyone" until R3b, and it never was: see the chip
                       list in the raise form. */
                    <span className="dz-esc-scope">General</span>
                )}
                {item.scope === "resource" && (
                    <span
                        className="dz-esc-scope"
                        title={item.resources && item.resources.length
                            ? item.resources.map((r) => r.name).join(", ")
                            : undefined}
                    >
                        {item.resources && item.resources.length
                            ? `${item.resources.length} named`
                            : "Resource"}
                    </span>
                )}
            </button>

            <p className="dz-esc-sub">
                {whereFrom(item)}
                {item.owner_name ? ` - owner ${item.owner_name}` : ""}
                {/* The team as a tag, not as the end of the sentence. A
                    team name on its own is a name three clients could
                    share; with the client in front of it, it is an
                    address. */}
                {item.team_name && (
                    <span className="dz-esc-tag">
                        {item.client_name ? `${item.client_name} - ` : ""}{item.team_name}
                    </span>
                )}
            </p>

            {open && (
                <Detail
                    id={item.escalation_id}
                    administer={administer}
                    pulse={pulse}
                    onChanged={onChanged}
                    onOpenChat={item.conversation_id ? onOpenChat : null}
                />
            )}
        </li>
    );
}

// ── The detail, loaded when a row is opened ──────────────────────────────

function Detail({ id, administer, pulse, onChanged, onOpenChat }) {
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState("");

    // What the SERVER said this person may do to this escalation. Not a
    // role read here: see the note beside the panel below.
    const canAct = Boolean(state && state.can && state.can.act);

    const [resolution, setResolution] = useState("");
    const [noteText, setNoteText] = useState("");
    const [owner, setOwner] = useState("");
    const [people, setPeople] = useState([]);

    const load = useCallback(async () => {
        try {
            const answer = await api.get(`/api/v1/escalations/${id}`);
            setState(answer);
            setOwner(answer.escalation.owner_emp_id || "");
            setTrouble("");
            // The stamp moves because somebody looked, which is what this
            // call means and the only thing it means.
            api.post(`/api/v1/escalations/${id}/seen`, {}).catch(() => {});
        } catch (e) {
            setTrouble(e.message);
        }
        // pulse is not read in here. It is in the dependency list on
        // purpose: it is the shell's way of saying "ask again", and the
        // whole answer is re-read rather than patched, so the timeline,
        // the resolution and the buttons can never disagree with the
        // status above them.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, pulse]);

    useEffect(() => { load(); }, [load]);

    // Who could own it. Only fetched for an admin and only once the detail
    // is open, because it is a team member list and nobody else needs it.
    useEffect(() => {
        if (!administer || !state) return;
        let gone = false;
        api.get(`/api/v1/workspaces/${state.escalation.team_id}/members`)
            .then((answer) => {
                if (gone) return;
                // Employees only. An escalation is Dolluz work, and the
                // server refuses a client as an owner anyway; offering one
                // here would be a button that cannot work.
                setPeople((answer.members || []).filter((m) => m.kind === "employee"));
            })
            .catch(() => {});
        return () => { gone = true; };
    }, [administer, state]);

    // `becomes` is the status this action puts the escalation into, or
    // null for one that leaves it where it is, like setting an owner. The
    // shell needs it to know which tab to follow the row to.
    async function act(what, path, body, becomes) {
        if (busy) return;
        setBusy(what);
        setTrouble("");
        try {
            await api.post(`/api/v1/escalations/${id}${path}`, body || {});
            await load();
            onChanged({ id, status: becomes || null, reference: state.escalation.reference });
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy("");
        }
    }

    if (trouble && !state) {
        return <p className="dz-esc-trouble" role="status">{trouble}</p>;
    }
    if (!state) return <p className="dz-esc-loading">Loading.</p>;

    const esc = state.escalation;

    return (
        <div className="dz-esc-detail">
            {trouble && <p className="dz-esc-trouble" role="alert">{trouble}</p>}

            {/* THE TICKETS SHAPE, 31 December. Left is what you do and
                what happened; right is a quiet stack of facts that never
                asks anything of you. Before this round both columns held
                buttons, so there was nowhere on the screen that was only
                information and nowhere that was only actions.

                F2 page 2 puts Status and owner plus Internal notes down
                the right. They move left with everything else you can
                press, which is the one rule that makes the Tickets detail
                readable. */}
            <div className="dz-esc-detail-grid">
                <div className="dz-esc-detail-main">
                    {/* ── WHAT YOU CAN DO ─────────────────────────────────
                        R3b, sir's answer 5: acknowledging and resolving
                        belong to the people the escalation was SENT to as
                        well as to a dChat admin. Setting an owner,
                        reopening and the internal notes stay admin only.
                        can.act is the server's answer, not a role read
                        here, and every button calls a route that works the
                        permission out again. */}
                    {(administer || canAct || state.can.withdraw || onOpenChat) && (
                        <section className="dz-esc-panel">
                            <h3 className="dz-esc-panel-title">What you can do</h3>

                            {(administer || canAct) && (
                                <>
                                    <div className="dz-esc-states" role="group" aria-label="Status">
                                        {["open", "acknowledged", "resolved"].map((st) => (
                                            <span
                                                key={st}
                                                className={`dz-esc-pip${esc.status === st ? " is-on" : ""}`}
                                            >
                                                {STATUS_WORD[st]}
                                            </span>
                                        ))}
                                    </div>

                                    {administer && (
                                        <Dropdown
                                            id={`dz-esc-owner-${id}`}
                                            label="Owner"
                                            value={owner}
                                            onChange={(value) => {
                                                setOwner(value);
                                                act("owner", "/owner", { owner_emp_id: value || null });
                                            }}
                                            options={[
                                                { value: "", label: "Nobody yet" },
                                                ...people.map((pp) => ({ value: String(pp.id), label: pp.name })),
                                            ]}
                                        />
                                    )}

                                    {esc.status === "open" && (
                                        <button
                                            type="button"
                                            className="dz-esc-primary"
                                            disabled={busy === "ack"}
                                            onClick={() => act("ack", "/acknowledge", null, "acknowledged")}
                                            title="Say it has been seen and is being dealt with"
                                        >
                                            <FiCheck aria-hidden="true" />
                                            {busy === "ack" ? "Acknowledging..." : "Acknowledge"}
                                        </button>
                                    )}

                                    {esc.status !== "resolved" && (
                                        <div className="dz-esc-resolve">
                                            {/* NOT "shared in the chat" any more. R3b
                                                stopped the resolve route posting a
                                                system message into the room the
                                                escalation came from: it put the words
                                                somebody typed about a third person in
                                                front of everybody in that room. The
                                                note is still required and the person
                                                who raised it still reads it, here. */}
                                            <label className="dz-label" htmlFor={`dz-esc-res-${id}`}>
                                                Resolution note
                                            </label>
                                            <textarea
                                                id={`dz-esc-res-${id}`}
                                                className="dz-esc-textarea"
                                                rows={3}
                                                value={resolution}
                                                onChange={(e) => setResolution(e.target.value)}
                                                placeholder="What was done, in the words the person who raised it will read."
                                            />
                                            {/* THE REASON IS ON THE BUTTON, not in a
                                                paragraph under it. 31 December: the
                                                standing hint was on the screen from
                                                the moment the panel opened, saying
                                                nothing that the greyed button and its
                                                tooltip do not. */}
                                            <button
                                                type="button"
                                                className="dz-esc-primary"
                                                disabled={busy === "resolve" || !resolution.trim()}
                                                onClick={() => act("resolve", "/resolve", { resolution_note: resolution }, "resolved")}
                                                title={resolution.trim()
                                                    ? "Close it and send the note to whoever raised it"
                                                    : "Say what was done first. The person who raised it reads this"}
                                            >
                                                <FiCheckCircle aria-hidden="true" />
                                                {busy === "resolve" ? "Resolving..." : "Mark resolved"}
                                            </button>
                                        </div>
                                    )}

                                    {administer && esc.status === "resolved" && (
                                        <button
                                            type="button"
                                            className="dz-esc-ghost"
                                            disabled={busy === "reopen"}
                                            onClick={() => act("reopen", "/reopen", null, "open")}
                                            title="Put it back to open"
                                        >
                                            <FiRotateCcw aria-hidden="true" /> Reopen later
                                        </button>
                                    )}
                                </>
                            )}

                            {state.can.withdraw && (
                                <button
                                    type="button"
                                    className="dz-esc-ghost dz-esc-ghost--warn"
                                    disabled={busy === "withdraw"}
                                    title="Take it back. It comes off every list"
                                    onClick={async () => {
                                        setBusy("withdraw");
                                        try {
                                            await api.del(`/api/v1/escalations/${id}`);
                                            // No status: a withdrawn escalation is on
                                            // no list at all, which is the one case
                                            // that is told in words.
                                            onChanged({ id, status: null, reference: esc.reference });
                                        } catch (e) {
                                            setTrouble(e.message);
                                        } finally {
                                            setBusy("");
                                        }
                                    }}
                                >
                                    <FiTrash2 aria-hidden="true" /> Withdraw it
                                </button>
                            )}
                        </section>
                    )}

                    <section className="dz-esc-panel">
                        <h3 className="dz-esc-panel-title">Timeline</h3>
                        <ol className="dz-esc-timeline">
                            {state.timeline.map((line) => (
                                <li key={line.event_id}>
                                    <span className="dz-esc-when">
                                        {whenExact(line.created_time)}
                                    </span>
                                    <span className="dz-esc-what">{wordFor(line)}</span>
                                </li>
                            ))}
                            {esc.status !== "resolved" && (
                                <li className="dz-esc-waiting">
                                    <span className="dz-esc-when">
                                        <FiClock aria-hidden="true" />
                                    </span>
                                    <span className="dz-esc-what">
                                        {esc.status === "open"
                                            ? "Waiting for acknowledgement"
                                            : "Waiting to be resolved"}
                                    </span>
                                </li>
                            )}
                        </ol>

                        {esc.resolution_note && (
                            <div className="dz-esc-resolution">
                                <strong>Resolution</strong>
                                <p>{esc.resolution_note}</p>
                            </div>
                        )}
                    </section>

                    {state.messages.length > 0 && (
                        <section className="dz-esc-panel">
                            <h3 className="dz-esc-panel-title">Linked messages</h3>
                            <ul className="dz-esc-linked">
                                {state.messages.map((m) => (
                                    <li key={m.link_id}>
                                        <span className="dz-esc-linked-who">{m.who}</span>
                                        <span className="dz-esc-linked-body">
                                            {m.deleted ? "This message was deleted." : m.body}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {administer && (
                        <section className="dz-esc-panel">
                            <h3 className="dz-esc-panel-title">Internal notes</h3>
                            <p className="dz-esc-card-note">
                                Admins only. The client never sees these.
                            </p>
                            <ul className="dz-esc-notes">
                                {state.notes.map((n) => (
                                    <li key={n.note_id}>
                                        <span className="dz-esc-note-who">{n.author}</span>
                                        <span className="dz-esc-note-body">{n.body}</span>
                                        {n.mine && (
                                            <button
                                                type="button"
                                                className="dz-esc-note-remove"
                                                title="Remove this note"
                                                aria-label="Remove this note"
                                                onClick={async () => {
                                                    try {
                                                        await api.del(`/api/v1/escalations/${id}/notes/${n.note_id}`);
                                                        await load();
                                                    } catch (e) {
                                                        setTrouble(e.message);
                                                    }
                                                }}
                                            >
                                                <FiX aria-hidden="true" />
                                            </button>
                                        )}
                                    </li>
                                ))}
                                {state.notes.length === 0 && (
                                    <li className="dz-esc-note-none">No notes yet.</li>
                                )}
                            </ul>
                            <textarea
                                className="dz-esc-textarea"
                                rows={2}
                                value={noteText}
                                onChange={(e) => setNoteText(e.target.value)}
                                placeholder="Add a note"
                                aria-label="Add an internal note"
                            />
                            <button
                                type="button"
                                className="dz-esc-ghost"
                                disabled={busy === "note" || !noteText.trim()}
                                title={noteText.trim()
                                    ? "Save this note. Admins only"
                                    : "Write the note first"}
                                onClick={async () => {
                                    if (!noteText.trim()) return;
                                    await act("note", "/notes", { body: noteText });
                                    setNoteText("");
                                }}
                            >
                                <FiCornerUpLeft aria-hidden="true" /> Add a note
                            </button>
                        </section>
                    )}
                </div>

                {/* ── THE FACTS, and nothing to press but one link ────────
                    Who, When and Workspace, in the same order and under
                    the same three headings as the Tickets detail, so
                    somebody who knows one page knows the other. */}
                <aside className="dz-esc-detail-side">
                    <section className="dz-esc-panel">
                        <h3 className="dz-esc-panel-title">Who</h3>
                        <dl className="dz-esc-facts">
                            <div>
                                <dt>Raised by</dt>
                                <dd>{esc.raised_by_me ? `${esc.raised_by} (you)` : esc.raised_by}</dd>
                            </div>
                            <div>
                                <dt>Owner</dt>
                                <dd>{esc.owner_name || "Nobody yet"}</dd>
                            </div>
                            {/* WHO IT WENT TO. R3b. Employees only: the
                                server does not send this list to a client
                                at all, for the same reason it never tells
                                them an internal note exists. A row raised
                                before R3b has no list, and says so rather
                                than showing an empty one. */}
                            {esc.audience_set ? (
                                esc.sent_to && esc.sent_to.length > 0 && (
                                    <div>
                                        <dt>Sent to</dt>
                                        <dd>
                                            <ul className="dz-esc-sentto-list">
                                                {esc.sent_to.map((pp) => (
                                                    <li key={`${pp.name}-${pp.reason}`}>
                                                        <span className="dz-esc-person-name">{pp.name}</span>
                                                        <span className="dz-esc-person-id">
                                                            {REASON_WORD[pp.reason] || pp.reason}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        </dd>
                                    </div>
                                )
                            ) : (
                                <div>
                                    <dt>Sent to</dt>
                                    <dd>
                                        <span className="dz-esc-note">
                                            Raised before escalations went to named
                                            people, so the team sees it.
                                        </span>
                                    </dd>
                                </div>
                            )}
                        </dl>
                    </section>

                    <section className="dz-esc-panel">
                        <h3 className="dz-esc-panel-title">When</h3>
                        <dl className="dz-esc-facts">
                            <div>
                                <dt>Raised</dt>
                                <dd>{whenExact(esc.raised_time)}</dd>
                            </div>
                            <div>
                                <dt>Acknowledged</dt>
                                <dd>
                                    {esc.acknowledged_time
                                        ? `${whenExact(esc.acknowledged_time)} - after ${spell(esc.minutes_to_acknowledge)}`
                                        : "Not yet"}
                                </dd>
                            </div>
                            <div>
                                <dt>{esc.status === "resolved" ? "Resolved" : "Age"}</dt>
                                <dd>
                                    {esc.status === "resolved"
                                        ? `${whenExact(esc.resolved_time)} - in ${spell(esc.minutes_to_resolve)}`
                                        : `${spell(esc.minutes_open)} open so far`}
                                </dd>
                            </div>
                        </dl>
                    </section>

                    <section className="dz-esc-panel">
                        <h3 className="dz-esc-panel-title">Workspace</h3>
                        <p className="dz-esc-desc">
                            {esc.client_name ? `${esc.client_name} - ` : ""}{esc.team_name}
                        </p>
                        {onOpenChat && (
                            <button type="button" className="dz-esc-ghost" onClick={onOpenChat}>
                                <FiMessageSquare aria-hidden="true" /> Open in chat
                            </button>
                        )}
                    </section>
                </aside>
            </div>
        </div>
    );
}

// WHERE IT WAS RAISED, in a sentence.
//
// "You raised it in Team meeting" was wrong twice over: an escalation
// raised inside a chat was not raised "in" a team, and the team name on its
// own does not say whose team. A chat and a form are two different stories
// and they get two different sentences. The server sends the pieces:
// whether it came from a chat, what kind of chat, who else is in it
// (leaving out the reader and the raiser), and whether the reader is in it.
export function whereFrom(item) {
    const mine = item.raised_by_me;
    const who = mine ? "You" : item.raised_by;

    if (!item.conversation_id) {
        // From the form on this page, so there is no chat to name. The
        // team used to be repeated here, and the row already carries it
        // as a chip directly underneath: the same two words twice, one
        // line apart, read as a mistake rather than as emphasis. The
        // chip is the one that stays, because it is also the thing you
        // scan a list by.
        return `${who} raised it`;
    }

    const dm = item.conversation_kind === "dm";
    const room = item.conversation_name || (dm ? "" : "a chat");

    if (mine) {
        return dm
            ? `You raised it from your chat with ${item.conversation_with || "them"}`
            : `You raised it from ${room}`;
    }
    // Somebody else raised it, and the reader is the other half of that
    // chat. Naming them back to themselves would be odd.
    if (dm && item.in_conversation) return `${who} raised it from your chat`;
    if (dm) {
        return item.conversation_with
            ? `${who} raised it from a chat with ${item.conversation_with}`
            : `${who} raised it from a one to one chat`;
    }
    return `${who} raised it from ${room}`;
}

// The timeline in words. The server stores a kind and identifiers; the
// wording lives here, where somebody changing it can see the sentence.
function wordFor(line) {
    switch (line.kind) {
        case "raised": return `${line.who} raised it`;
        case "notified": return `Dolluz leadership notified: ${(line.detail || {}).people || 0} people, in app and by email`;
        case "acknowledged": return `${line.who} acknowledged it`;
        case "owner_set": {
            const d = line.detail || {};
            if (!d.owner) return `${line.who} cleared the owner`;
            return d.with_acknowledgement
                ? `${line.who} took it on`
                : `${line.who} set the owner`;
        }
        case "note_added": return `${line.who} added an internal note`;
        case "resolved": return `${line.who} marked it resolved`;
        case "reopened": return `${line.who} reopened it`;
        case "message_linked": return `${line.who} linked a message`;
        default: return line.kind;
    }
}

// ── Raising one from this screen ─────────────────────────────────────────
// No conversation, so a team has to be picked. The list is the teams the
// server told us this person is in, and the server checks it again.

// ── Raising one ──────────────────────────────────────────────────────────
//
// WHO IT IS FOR is the question this form grew in R3. Three answers, and
// they are about reach, so the form says what each one reaches rather than
// making somebody learn three words:
//
//   General    everyone at Dolluz working with this client
//   Team       one team
//   Resource   named people on that team
//
// AND WHO IT GOES TO is the second question, added in R3b, which is a
// different one: "Escalation for" says who it is ABOUT, "Escalate to" says
// who is TOLD and who may act on it. The two were one field until sir
// separated them, and separating them is the whole of R3b.
//
//   General    the always-included person and nobody else. The list is
//              shown, ticked and LOCKED, because a general escalation is
//              the whole company's problem and goes to the one person who
//              answers for it.
//   Team       that person, pre-ticked, plus anybody else from the
//              company recipient list.
//   Resource   the same, and dChat adds each named person's own manager
//              without being asked.
//
// THE PEOPLE A RESOURCE ESCALATION NAMES DO NOT SEE IT. Sir's answer 2, and
// the form says so where the names are picked rather than leaving somebody
// to find out.
//
// THE FORM IS ALWAYS OPEN. It used to sit behind a "Raise an escalation"
// button that opened the same form in the same place. One click to reach
// THE FORM IS BEHIND A BUTTON. It sat open on the page for one round,
// after an earlier round had put it behind a button and been told the
// click bought nothing. What changed Pavithran's mind on 31 December was
// the screen rather than the argument: an always-open form took a third
// of the width from the list, and on a laptop the one open escalation was
// off to the side of it. So: a button in the top right, a panel above the
// list, Clear to empty it and Close or Escape to put it away. Anything
// somebody can fill in they must still be able to abandon, so both exist.
//
// F1 page 5 draws the form always open. This is the one place this round
// departs from a frozen screen rather than extending it, and it is to be
// confirmed with sir at the demo.
function RaiseForm({ viewer, onClose, onDone }) {
    const [teams, setTeams] = useState([]);
    // Escape puts the panel away, like every other panel in dChat. The
    // close button says what that costs when there is something typed.
    useEscapeToClose(onClose);
    const [teamId, setTeamId] = useState("");
    const [title, setTitle] = useState("");
    const [urgency, setUrgency] = useState("normal");
    // GENERAL IS WHERE THE FORM STARTS. It is the shape that asks for
    // nothing else, so an empty form has nothing in it waiting to be
    // filled in beyond the words themselves.
    const [scope, setScope] = useState("general");

    // The people a Resource escalation may name, for the team above.
    const [people, setPeople] = useState([]);
    const [peopleState, setPeopleState] = useState("idle");
    const [picked, setPicked] = useState([]);

    // WHO IT GOES TO. The one company-wide recipient list, read once: it is
    // the same list for every team and every shape, so it does not follow
    // the team dropdown the way the Resource list does.
    //
    // `always` is the ids that are locked on. They are not in `sendTo`,
    // because a locked tick is not a choice somebody made and putting it in
    // the same list would let an unlucky render take it out again. The
    // server adds them whatever the request says.
    const [recipients, setRecipients] = useState([]);
    const [always, setAlways] = useState([]);
    const [sendTo, setSendTo] = useState([]);

    // The last thing before it is raised. An escalation tells Dolluz
    // leadership at once and cannot be unsent, which is the one thing on
    // this page that cannot be undone quietly.
    const [confirming, setConfirming] = useState(false);

    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");
    const titleRef = useRef(null);
    const confirmRef = useRef(null);

    // WHO MAY BE SENT AN ESCALATION, read once when the form opens and
    // again whenever an Admin changes the list. A form left open while
    // somebody is added would otherwise offer yesterday's list, and the
    // person it leaves out is the person it was opened to reach.
    const loadRecipients = useCallback(() => {
        api.get("/api/v1/escalations/recipients")
            .then((answer) => {
                setRecipients(answer.recipients || []);
                setAlways(answer.always || []);
            })
            .catch(() => { setRecipients([]); setAlways([]); });
    }, []);

    useEffect(() => onSetupChanged("escalation-recipients", loadRecipients), [loadRecipients]);

    useEffect(() => {
        api.get("/api/v1/workspaces")
            .then((answer) => {
                const list = answer.workspaces || [];
                setTeams(list);
                if (list.length === 1) setTeamId(String(list[0].team_id));
            })
            .catch((e) => setTrouble(e.message));
        // The recipient list. A list that cannot be read is not a form that
        // cannot be used: the always-included person is added by the server
        // whatever arrives, so the escalation still reaches somebody and the
        // only thing lost is the chance to add anybody else. Said on screen
        // rather than silently.
        loadRecipients();
        if (titleRef.current) titleRef.current.focus();
    }, [loadRecipients]);

    // EVERY RESOURCE THIS PERSON MAY CHAT WITH, not one team's worth. A
    // resource escalation is about named people, so the form does not ask
    // for a team first and the list is not cut down by one: the server
    // sends back everybody across the teams this person is in, and it is
    // the same wall either way.
    useEffect(() => {
        setPicked([]);
        if (scope !== "resource") { setPeople([]); setPeopleState("idle"); return undefined; }

        let gone = false;
        setPeopleState("loading");
        api.get("/api/v1/escalations/people")
            .then((answer) => {
                if (gone) return;
                setPeople(answer.people || []);
                setPeopleState("ready");
            })
            .catch(() => { if (!gone) setPeopleState("failed"); });
        return () => { gone = true; };
    }, [scope]);

    // Focus the confirm when it appears, so Enter does not fall through to
    // whatever was focused before it.
    useEffect(() => {
        if (confirming && confirmRef.current) confirmRef.current.focus();
    }, [confirming]);

    const toggle = (empId) => setPicked((was) =>
        was.includes(empId) ? was.filter((e) => e !== empId) : [...was, empId]);

    // Choosing General throws away the chosen recipients, because a general
    // escalation has none: leaving them ticked and ignoring them would be a
    // form that says one thing and sends another.
    const chooseScope = (value) => {
        setScope(value);
        // A general escalation is about nothing in particular: not a team,
        // not a person, and nobody but leadership is sent it. Everything
        // the other two shapes asked for is dropped rather than carried
        // along out of sight, because a form that sends what it stopped
        // showing is a form that lies.
        if (value === "general") { setSendTo([]); setPicked([]); }
        // Only a team escalation is about a team, so the other two let the
        // field go rather than keeping an answer out of sight.
        if (value !== "team") setTeamId("");
        if (value !== "resource") setPicked([]);
        // Coming back to Team, the field returns the way the form
        // starts: filled in when there is only one team to be in, empty
        // when there is a choice to make.
        if (value === "team" && teams.length === 1) {
            setTeamId(String(teams[0].team_id));
        }
    };

    // The two halves of the resource list: what is left to add, and who
    // has been added, in the order the list itself is in.
    const unpicked = people.filter((p) => !picked.includes(p.emp_id));
    const pickedPeople = people.filter((p) => picked.includes(p.emp_id));

    const toggleSendTo = (empId) => setSendTo((was) =>
        was.includes(empId) ? was.filter((e) => e !== empId) : [...was, empId]);

    // Whoever is on it: the locked people plus the chosen ones, for the
    // sentence on the confirm step.
    const goingTo = recipients.filter(
        (p) => always.includes(p.emp_id) || (scope !== "general" && sendTo.includes(p.emp_id))
    );

    // What is still missing, in the words that go under the button. Every
    // disabled button on this page says what it is waiting for.
    const missing = !title.trim()
        ? "Say what the problem is"
        : (scope === "team" && !teamId)
            ? "Pick which team this is about"
            : scope === "resource" && peopleState === "failed"
                ? "The people you work with could not be loaded. Try Team instead."
                : scope === "resource" && peopleState === "ready" && people.length === 0
                    ? "Nobody from Dolluz is on your teams yet. Choose General or Team."
                    : scope === "resource" && picked.length === 0
                        ? "Pick at least one person, or choose Team"
                        : "";

    const team = teams.find((t) => String(t.team_id) === String(teamId));
    const teamLabel = team ? `${team.client_name} - ${team.name}` : "";

    // Who the escalation is FOR, in one line, for the confirm step. One
    // row said "1 named person" and a second row under it said which
    // person: two lines to carry one name. This is that one line. Who it
    // GOES TO is its own row: see goingTo.
    const forWhom = scope === "general"
        ? "General"
        : scope === "team"
            ? (teamLabel || "the chosen team")
            : people.filter((p) => picked.includes(p.emp_id)).map((p) => p.name).join(", ");

    async function raise() {
        if (busy || missing) return;
        setBusy(true);
        setTrouble("");
        try {
            const answer = await api.post("/api/v1/escalations", {
                title: title.trim(),
                urgency,
                // A team is sent only by the shape that is about one.
                // The other two are anchored by the server, because the
                // table needs a team; nobody is asked to name one the
                // escalation is not about.
                team_id: scope === "team" ? Number(teamId) : undefined,
                scope,
                resources: scope === "resource" ? picked : undefined,
                // Only the chosen ones. The locked people are added by the
                // server, which is the only place that can be trusted to
                // know who they are.
                recipients: scope === "general" ? [] : sendTo,
            });
            onDone(answer.escalation);
        } catch (err) {
            // Back to the form with the reason showing. Staying on the
            // confirm would leave somebody pressing a button that has
            // already failed once.
            setConfirming(false);
            setTrouble(err.message);
        } finally {
            setBusy(false);
        }
    }

    function submit(e) {
        e.preventDefault();
        if (busy || missing) return;
        setConfirming(true);
    }

    // Nothing to close any more, so Clear empties what was typed. The team
    // is put back the way the form starts: the one team when there is one,
    // and nothing chosen when there are several.
    const anything = Boolean(title.trim()) || scope !== "general" || urgency !== "normal"
        || picked.length > 0 || sendTo.length > 0;
    function clearForm() {
        setTitle("");
        setScope("general");
        setUrgency("normal");
        setPicked([]);
        setSendTo([]);
        setTrouble("");
        setTeamId(teams.length === 1 ? String(teams[0].team_id) : "");
        if (titleRef.current) titleRef.current.focus();
    }

    if (confirming) {
        return (
            <div className="dz-esc-card dz-esc-confirm" role="alertdialog" aria-labelledby="dz-esc-confirm-title">
                <h2 className="dz-esc-card-title" id="dz-esc-confirm-title">Raise this escalation?</h2>
                <p className="dz-esc-confirm-what">{title.trim()}</p>
                <dl className="dz-esc-confirm-list">
                    {forWhom && <div><dt>Escalation for</dt><dd>{forWhom}</dd></div>}
                    <div><dt>Urgency</dt><dd>{urgency === "urgent" ? "Urgent, today" : "Normal"}</dd></div>
                    {goingTo.length > 0 && (
                        <div>
                            <dt>Escalate to</dt>
                            <dd>
                                {goingTo.map((p) => p.name).join(", ")}
                                {scope === "resource" && ", and each named person's manager"}
                            </dd>
                        </div>
                    )}
                </dl>
                <p className="dz-esc-card-note">
                    Dolluz leadership is told straight away and this cannot be
                    unsent. You can withdraw it afterwards, but the email will
                    already have gone.
                </p>
                {trouble && <p className="dz-esc-trouble" role="alert">{trouble}</p>}
                <div className="dz-esc-card-buttons">
                    <button
                        type="button"
                        className="dz-esc-ghost"
                        onClick={() => setConfirming(false)}
                        disabled={busy}
                    >
                        Back
                    </button>
                    <button
                        type="button"
                        className="dz-esc-primary"
                        ref={confirmRef}
                        onClick={raise}
                        disabled={busy}
                    >
                        <FiAlertTriangle aria-hidden="true" />
                        {busy ? "Raising..." : "Yes, raise it"}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <form className="dz-esc-card dz-esc-card--panel" onSubmit={submit} noValidate>
            <div className="dz-esc-card-head">
                <h2 className="dz-esc-card-title">Raise an escalation</h2>
                <button
                    type="button"
                    className="dz-icon-button"
                    onClick={onClose}
                    title={anything
                        ? "Close without raising it. What you have typed is thrown away"
                        : "Close the form"}
                    aria-label="Close the raise form"
                >
                    <FiX aria-hidden="true" />
                </button>
            </div>
            {/* THE ONE SENTENCE WORTH KEEPING from the card that used to
                sit in front of this form. It is not a reassurance, it is
                the rule: there is no Escalate button in a chat any more,
                and somebody looking for one needs to be told where it
                went. */}
            <p className="dz-esc-card-note">
                This is the one place an escalation is raised, by anybody,
                client or Dolluz.
            </p>

            <label className="dz-label" htmlFor="dz-esc-what">What needs attention?</label>
            <textarea
                id="dz-esc-what"
                ref={titleRef}
                className="dz-esc-textarea"
                rows={3}
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="One sentence. Everyone you escalate to reads this."
            />

            <span className="dz-label" id="dz-esc-for">Escalation for</span>
            <div className="dz-chips" role="group" aria-labelledby="dz-esc-for">
                {[
                    /* "Everyone" became "General" in R3b. It was never
                       everyone: it is the widest of the three and it is
                       the one that goes to leadership alone. A chip that
                       said Everyone and reached one person was the worst
                       sort of label. */
                    ["general", "General"],
                    ["team", "Team"],
                    ["resource", "Resource"],
                ].map(([value, label]) => (
                    <button
                        key={value}
                        type="button"
                        className={`dz-chip${scope === value ? " is-on" : ""}`}
                        aria-pressed={scope === value}
                        onClick={() => chooseScope(value)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <p className="dz-esc-card-note dz-esc-scope-note">
                {scope === "general"
                    ? "Goes to Dolluz leadership and nobody else."
                    : scope === "team"
                        ? `About the ${team ? team.name : "chosen"} team.`
                        : "About the people you pick. They are not told."}
            </p>

            {/* THE TEAM IS ASKED FOR ONLY WHEN THERE IS ONE TO ASK ABOUT.
                A general escalation is not about a team or a person, so
                the field is not there at all for one: a form that lets
                somebody choose General and then pick a team is a form
                that contradicts itself.

                ONE TEAM IS SHOWN, NOT HIDDEN. The form used to leave the
                dropdown out entirely when somebody was in a single team.
                It picked the right one, but it also meant the person
                never saw which team they were escalating against, and on
                a page about something going wrong that is exactly the
                fact they want confirmed. */}
            {scope === "team" && (teams.length === 1 ? (
                <div className="dz-esc-one-team">
                    <span className="dz-label">Team</span>
                    <p className="dz-esc-one-team-name">{teamLabel}</p>
                </div>
            ) : (
                <Dropdown
                    id="dz-esc-team"
                    label="Team"
                    value={teamId}
                    onChange={setTeamId}
                    options={[
                        { value: "", label: "Pick a team" },
                        ...teams.map((t) => ({
                            value: String(t.team_id),
                            label: `${t.client_name} - ${t.name}`,
                        })),
                    ]}
                />
            ))}

            {scope === "resource" && (
                /* THE RESOURCES, IN A DROPDOWN. Everybody this person may
                   chat with, across every team they are in, and no team
                   to choose first. Picking one adds it to the list under
                   the dropdown and takes it out of the dropdown, so the
                   same person cannot be added twice and the list reads as
                   the answer rather than as a wall of empty boxes. */
                <div className="dz-esc-people dz-esc-people--about">
                    {peopleState === "loading" && <p className="dz-esc-empty">Loading people.</p>}
                    {peopleState === "failed" && (
                        <p className="dz-esc-trouble" role="status">
                            The people you work with could not be loaded.
                        </p>
                    )}
                    {peopleState === "ready" && people.length === 0 && (
                        <p className="dz-esc-empty">
                            Nobody from Dolluz is on your teams yet.
                        </p>
                    )}

                    {peopleState === "ready" && people.length > 0 && (
                        <Dropdown
                            id="dz-esc-resource"
                            label="Who is it about?"
                            value=""
                            onChange={(value) => { if (value) toggle(value); }}
                            options={[
                                {
                                    // MULTI-SELECT, so it says so. "Pick a
                                    // person" read as though choosing one
                                    // closed the question.
                                    value: "",
                                    label: unpicked.length
                                        ? "Pick people"
                                        : "Everybody is already on it",
                                },
                                ...unpicked.map((p) => ({
                                    value: p.emp_id,
                                    /* Name and employee id, and no email.
                                       The member list already refuses to
                                       send a client an email address and
                                       this list is read by clients too. */
                                    label: `${p.name} - ${p.emp_id}`,
                                })),
                            ]}
                        />
                    )}

                    {pickedPeople.length > 0 && (
                        <ul className="dz-esc-picked">
                            {pickedPeople.map((p) => (
                                <li key={p.emp_id}>
                                    <span className="dz-esc-person-name">{p.name}</span>
                                    <span className="dz-esc-person-id">{p.emp_id}</span>
                                    <button
                                        type="button"
                                        className="dz-icon-button dz-icon-button--sm"
                                        onClick={() => toggle(p.emp_id)}
                                        title={`Take ${p.name} off`}
                                    >
                                        <FiX aria-hidden="true" />
                                        <span className="dz-visually-hidden">Take {p.name} off</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {/* WHO IS TOLD. A different question from the one above, and
                the form keeps them apart: see the long note at the top of
                this component. */}
            <span className="dz-label" id="dz-esc-to">Escalate to</span>
            {recipients.length === 0 ? (
                <p className="dz-esc-card-note dz-esc-scope-note">
                    Nobody else is set up to be sent escalations yet. An
                    admin can change that in dAdmin.
                </p>
            ) : (
                <>
                    <div className="dz-esc-people" role="group" aria-labelledby="dz-esc-to">
                        {recipients.map((p) => {
                            const locked = always.includes(p.emp_id);
                            const on = locked || (scope !== "general" && sendTo.includes(p.emp_id));
                            return (
                                <label
                                    key={p.emp_id}
                                    className={`dz-esc-person${locked || scope === "general" ? " is-locked" : ""}`}
                                    title={
                                        locked
                                            ? "Always on every escalation"
                                            : scope === "general"
                                                ? "A general escalation goes to leadership only"
                                                : undefined
                                    }
                                >
                                    <input
                                        type="checkbox"
                                        checked={on}
                                        /* Locked, not hidden. Somebody raising
                                           one should see who it reaches, and
                                           a tick they cannot remove says that
                                           better than a sentence. */
                                        disabled={locked || scope === "general"}
                                        onChange={() => toggleSendTo(p.emp_id)}
                                    />
                                    <span className="dz-esc-person-name">{p.name}</span>
                                    {locked
                                        ? <span className="dz-esc-person-id">always</span>
                                        : <span className="dz-esc-person-id">{p.position || p.emp_id}</span>}
                                </label>
                            );
                        })}
                    </div>
                    <p className="dz-esc-card-note dz-esc-scope-note">
                        {scope === "general"
                            ? "A general escalation goes to leadership only, so the rest are switched off."
                            : scope === "resource"
                                ? "Each person you named above also has their own manager told, if dAdmin has one for them."
                                : "Everyone ticked is told, and can acknowledge and resolve it."}
                    </p>
                </>
            )}

            <span className="dz-label" id="dz-esc-urgency">Urgency</span>
            <div className="dz-chips" role="group" aria-labelledby="dz-esc-urgency">
                <button
                    type="button"
                    className={`dz-chip${urgency === "normal" ? " is-on" : ""}`}
                    aria-pressed={urgency === "normal"}
                    onClick={() => setUrgency("normal")}
                >
                    Normal
                </button>
                <button
                    type="button"
                    className={`dz-chip${urgency === "urgent" ? " is-on" : ""}`}
                    aria-pressed={urgency === "urgent"}
                    onClick={() => setUrgency("urgent")}
                >
                    <FiAlertTriangle aria-hidden="true" /> Urgent - today
                </button>
            </div>

            {trouble && <p className="dz-esc-trouble" role="alert">{trouble}</p>}

            <div className="dz-esc-card-buttons">
                <button
                    type="button"
                    className="dz-esc-ghost"
                    onClick={clearForm}
                    disabled={!anything}
                    title={anything ? "Empty the form" : "Nothing to clear yet"}
                >
                    Clear
                </button>
                <button
                    type="submit"
                    className="dz-esc-primary"
                    disabled={Boolean(busy) || Boolean(missing)}
                    title={missing || "Check it, then raise it"}
                >
                    <FiUser aria-hidden="true" />
                    Raise escalation
                </button>
            </div>
            {/* THE GREYED BUTTON CARRIES THE REASON, in its tooltip, and
                this line is the second place it is said. 31 December: on
                an untouched form it was a hint sitting on the screen
                before anybody had done anything, which is the noise this
                round is removing. Once somebody has started filling it
                in, what is still missing is worth saying out loud. */}
            {anything && missing && !trouble && (
                <p className="dz-esc-missing">{missing}</p>
            )}
            <p className="dz-esc-card-foot">
                {viewer && viewer.kind === "client"
                    ? "Dolluz leadership is always told, and you see every update here. The email says only that there is an escalation, never what it says."
                    : "Dolluz leadership is always told, whoever raises it. The email says only that there is an escalation, never what it says."}
            </p>
        </form>
    );
}
