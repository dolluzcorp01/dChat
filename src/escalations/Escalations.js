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
    FiMessageSquare, FiRotateCcw, FiTrash2, FiUser, FiX,
} from "react-icons/fi";
import { api } from "../api";
import { useSession } from "../session";
import { getSocket } from "../realtime";
import Dropdown from "../chat/Dropdown";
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
            setList(answer.escalations || []);
            setCounts(answer.counts || { all: 0, open: 0, acknowledged: 0, resolved: 0 });
            setAdminister(Boolean(answer.can && answer.can.administer));
            setTrouble("");
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setLoading(false);
        }
    }, [status]);

    useEffect(() => { load(); }, [load]);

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

    return (
        <div className="dz-page dz-esc">
            <header className="dz-page-head">
                <h1 className="dz-page-title">Escalations</h1>
                {/* SAID ONCE ON THE PAGE. "Dolluz leadership is told" used
                    to appear here, again in the card, and again under the
                    form. Three times is not three reassurances, it is
                    noise, and the one that counts is the one next to the
                    button that does it. */}
                <p className="dz-page-summary">
                    Raise an issue straight to Dolluz leadership and follow it to
                    closure. Every update appears here.
                </p>
            </header>

            {/* THE FORM IS ON THE LEFT AND THE LIST ON THE RIGHT, which is
                the other way round from how this page shipped. Raising one
                is what somebody comes here to do when something is wrong,
                and on a page people reach in a hurry the thing they came
                for should not be the thing they have to look for. The list
                keeps the wider half, because it is the half you read.

                In the markup the form comes FIRST, so it is also what a
                screen reader and the tab key reach first. Ordering this
                with CSS alone would put them out of step. */}
            <div className="dz-esc-layout">
                <aside className="dz-esc-side">
                    <RaiseForm
                        viewer={data && data.viewer}
                        onDone={(made) => {
                            change("open", made.escalation_id);
                            load();
                        }}
                    />
                </aside>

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

                    {trouble && (
                        <p className="dz-esc-trouble" role="status">
                            <FiAlertTriangle aria-hidden="true" /> {trouble}
                        </p>
                    )}

                    {loading && <p className="dz-esc-empty">Loading escalations.</p>}

                    {!loading && list.length === 0 && (
                        <p className="dz-esc-empty">
                            {status === "all"
                                ? "Nothing has been escalated yet. Raise the first one with the form on the left."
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
                                onChanged={load}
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
                    <span className="dz-esc-scope">Everyone</span>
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
                            : "Named people"}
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

    async function act(what, path, body) {
        if (busy) return;
        setBusy(what);
        setTrouble("");
        try {
            await api.post(`/api/v1/escalations/${id}${path}`, body || {});
            await load();
            onChanged();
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

            <div className="dz-esc-detail-grid">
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

                    {state.messages.length > 0 && (
                        <>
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
                        </>
                    )}

                    <div className="dz-esc-actions">
                        {onOpenChat && (
                            <button type="button" className="dz-esc-ghost" onClick={onOpenChat}>
                                <FiMessageSquare aria-hidden="true" /> Open in chat
                            </button>
                        )}
                        {state.can.withdraw && (
                            <button
                                type="button"
                                className="dz-esc-ghost dz-esc-ghost--warn"
                                disabled={busy === "withdraw"}
                                onClick={async () => {
                                    setBusy("withdraw");
                                    try {
                                        await api.del(`/api/v1/escalations/${id}`);
                                        onChanged();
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
                    </div>
                </section>

                {administer && (
                    <section className="dz-esc-panel">
                        <h3 className="dz-esc-panel-title">Status and owner</h3>

                        <div className="dz-esc-states" role="group" aria-label="Status">
                            {["open", "acknowledged", "resolved"].map((s) => (
                                <span
                                    key={s}
                                    className={`dz-esc-pip${esc.status === s ? " is-on" : ""}`}
                                >
                                    {STATUS_WORD[s]}
                                </span>
                            ))}
                        </div>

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
                                ...people.map((p) => ({ value: String(p.id), label: p.name })),
                            ]}
                        />

                        {esc.status === "open" && (
                            <button
                                type="button"
                                className="dz-esc-primary"
                                disabled={busy === "ack"}
                                onClick={() => act("ack", "/acknowledge")}
                            >
                                <FiCheck aria-hidden="true" />
                                {busy === "ack" ? "Acknowledging..." : "Acknowledge"}
                            </button>
                        )}

                        {esc.status !== "resolved" && (
                            <div className="dz-esc-resolve">
                                <label className="dz-label" htmlFor={`dz-esc-res-${id}`}>
                                    Resolution note (shared in the chat)
                                </label>
                                <textarea
                                    id={`dz-esc-res-${id}`}
                                    className="dz-esc-textarea"
                                    rows={3}
                                    value={resolution}
                                    onChange={(e) => setResolution(e.target.value)}
                                    placeholder="What was done, in the words the client will read."
                                />
                                <button
                                    type="button"
                                    className="dz-esc-primary"
                                    disabled={busy === "resolve" || !resolution.trim()}
                                    onClick={() => act("resolve", "/resolve", { resolution_note: resolution })}
                                >
                                    <FiCheckCircle aria-hidden="true" />
                                    {busy === "resolve" ? "Resolving..." : "Mark resolved"}
                                </button>
                                {!resolution.trim() && (
                                    <p className="dz-esc-missing">
                                        Say what was done first. The person who raised it reads
                                        this in the chat.
                                    </p>
                                )}
                            </div>
                        )}

                        {esc.status === "resolved" && (
                            <button
                                type="button"
                                className="dz-esc-ghost"
                                disabled={busy === "reopen"}
                                onClick={() => act("reopen", "/reopen")}
                            >
                                <FiRotateCcw aria-hidden="true" /> Reopen later
                            </button>
                        )}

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
                            onClick={async () => {
                                if (!noteText.trim()) return;
                                await act("note", "/notes", { body: noteText });
                                setNoteText("");
                            }}
                        >
                            <FiCornerUpLeft aria-hidden="true" /> Add a note
                        </button>
                        {!noteText.trim() && (
                            <p className="dz-esc-missing">Write the note first.</p>
                        )}
                    </section>
                )}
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
// The scope is recorded and shown. It does not yet change who may
// acknowledge or resolve: that is R4, with its own tests. Saying so here
// so nobody reads this form and assumes the buttons already follow it.
//
// THE FORM IS ALWAYS OPEN. It used to sit behind a "Raise an escalation"
// button that opened the same form in the same place. One click to reach
// a form that was already the first thing on the page is a click that
// bought nothing, and on a page people come to in a hurry it bought it at
// the worst moment. Clear empties the form instead, because anything
// somebody can fill in they must be able to abandon.
function RaiseForm({ viewer, onDone }) {
    const [teams, setTeams] = useState([]);
    const [teamId, setTeamId] = useState("");
    const [title, setTitle] = useState("");
    const [urgency, setUrgency] = useState("normal");
    const [scope, setScope] = useState("team");

    // The people a Resource escalation may name, for the team above.
    const [people, setPeople] = useState([]);
    const [peopleState, setPeopleState] = useState("idle");
    const [picked, setPicked] = useState([]);

    // The last thing before it is raised. An escalation tells Dolluz
    // leadership at once and cannot be unsent, which is the one thing on
    // this page that cannot be undone quietly.
    const [confirming, setConfirming] = useState(false);

    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");
    const titleRef = useRef(null);
    const confirmRef = useRef(null);

    useEffect(() => {
        api.get("/api/v1/workspaces")
            .then((answer) => {
                const list = answer.workspaces || [];
                setTeams(list);
                if (list.length === 1) setTeamId(String(list[0].team_id));
            })
            .catch((e) => setTrouble(e.message));
        if (titleRef.current) titleRef.current.focus();
    }, []);

    // The picker's list follows the team. Changing team throws away the
    // picks rather than keeping names that may not be on the new team:
    // the server would refuse them anyway, and a checkbox that is ticked
    // but no longer offered is a checkbox nobody can untick.
    useEffect(() => {
        setPicked([]);
        if (scope !== "resource" || !teamId) { setPeople([]); setPeopleState("idle"); return undefined; }

        let gone = false;
        setPeopleState("loading");
        api.get(`/api/v1/escalations/people?team=${encodeURIComponent(teamId)}`)
            .then((answer) => {
                if (gone) return;
                setPeople(answer.people || []);
                setPeopleState("ready");
            })
            .catch(() => { if (!gone) setPeopleState("failed"); });
        return () => { gone = true; };
    }, [scope, teamId]);

    // Focus the confirm when it appears, so Enter does not fall through to
    // whatever was focused before it.
    useEffect(() => {
        if (confirming && confirmRef.current) confirmRef.current.focus();
    }, [confirming]);

    const toggle = (empId) => setPicked((was) =>
        was.includes(empId) ? was.filter((e) => e !== empId) : [...was, empId]);

    // What is still missing, in the words that go under the button. Every
    // disabled button on this page says what it is waiting for.
    const missing = !title.trim()
        ? "Say what the problem is"
        : !teamId
            ? "Pick which team this is about"
            : scope === "resource" && peopleState === "failed"
                ? "That team's people could not be loaded. Try Team instead."
                : scope === "resource" && peopleState === "ready" && people.length === 0
                    ? "Nobody from Dolluz is on that team yet. Choose General or Team."
                    : scope === "resource" && picked.length === 0
                        ? "Pick at least one person, or choose Team"
                        : "";

    const team = teams.find((t) => String(t.team_id) === String(teamId));
    const teamLabel = team ? `${team.client_name} - ${team.name}` : "";

    const reach = scope === "general"
        ? `everyone at Dolluz working with ${team ? team.client_name : "this client"}`
        : scope === "team"
            ? `the ${team ? team.name : "chosen"} team`
            : `${picked.length} named ${picked.length === 1 ? "person" : "people"}`;

    async function raise() {
        if (busy || missing) return;
        setBusy(true);
        setTrouble("");
        try {
            const answer = await api.post("/api/v1/escalations", {
                title: title.trim(),
                urgency,
                team_id: Number(teamId),
                scope,
                resources: scope === "resource" ? picked : undefined,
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
    const anything = Boolean(title.trim()) || scope !== "team" || urgency !== "normal" || picked.length > 0;
    function clearForm() {
        setTitle("");
        setScope("team");
        setUrgency("normal");
        setPicked([]);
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
                    <div><dt>Team</dt><dd>{teamLabel}</dd></div>
                    <div><dt>Goes to</dt><dd>{reach}</dd></div>
                    <div><dt>Urgency</dt><dd>{urgency === "urgent" ? "Urgent, today" : "Normal"}</dd></div>
                </dl>
                {scope === "resource" && picked.length > 0 && (
                    <p className="dz-esc-confirm-people">
                        {people.filter((p) => picked.includes(p.emp_id)).map((p) => p.name).join(", ")}
                    </p>
                )}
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
        <form className="dz-esc-card" onSubmit={submit} noValidate>
            <h2 className="dz-esc-card-title">Raise an escalation</h2>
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
                placeholder="One sentence. Dolluz leadership reads this."
            />

            {/* ONE TEAM IS SHOWN, NOT HIDDEN. The form used to leave the
                dropdown out entirely when somebody was in a single team.
                It picked the right one, but it also meant the person
                never saw which team they were escalating against, and on
                a page about something going wrong that is exactly the
                fact they want confirmed. */}
            {teams.length === 1 ? (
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
            )}

            <span className="dz-label" id="dz-esc-for">Escalation for</span>
            <div className="dz-chips" role="group" aria-labelledby="dz-esc-for">
                {[
                    ["general", "Everyone"],
                    ["team", "This team"],
                    ["resource", "Named people"],
                ].map(([value, label]) => (
                    <button
                        key={value}
                        type="button"
                        className={`dz-chip${scope === value ? " is-on" : ""}`}
                        aria-pressed={scope === value}
                        onClick={() => setScope(value)}
                    >
                        {label}
                    </button>
                ))}
            </div>
            <p className="dz-esc-card-note dz-esc-scope-note">
                {scope === "general"
                    ? `Everyone at Dolluz working with ${team ? team.client_name : "this client"} sees it.`
                    : scope === "team"
                        ? `Only the ${team ? team.name : "chosen"} team sees it.`
                        : "Only the people you name see it."}
            </p>

            {scope === "resource" && (
                <div className="dz-esc-people">
                    {!teamId && <p className="dz-esc-empty">Pick a team first.</p>}
                    {teamId && peopleState === "loading" && <p className="dz-esc-empty">Loading people.</p>}
                    {teamId && peopleState === "failed" && (
                        <p className="dz-esc-trouble" role="status">
                            That team&apos;s people could not be loaded.
                        </p>
                    )}
                    {teamId && peopleState === "ready" && people.length === 0 && (
                        <p className="dz-esc-empty">
                            Nobody from Dolluz is on that team yet.
                        </p>
                    )}
                    {people.map((p) => (
                        <label key={p.emp_id} className="dz-esc-person">
                            <input
                                type="checkbox"
                                checked={picked.includes(p.emp_id)}
                                onChange={() => toggle(p.emp_id)}
                            />
                            <span className="dz-esc-person-name">{p.name}</span>
                            {/* Name and employee id, and no email. The member
                                list already refuses to send a client an email
                                address and this list is read by clients too. */}
                            <span className="dz-esc-person-id">{p.emp_id}</span>
                        </label>
                    ))}
                </div>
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
            {missing && !trouble && <p className="dz-esc-missing">{missing}</p>}
            <p className="dz-esc-card-foot">
                {viewer && viewer.kind === "client"
                    ? "Dolluz leadership is always told, and you see every update here. The email says only that there is an escalation, never what it says."
                    : "Dolluz leadership is always told, whoever raises it. The email says only that there is an escalation, never what it says."}
            </p>
        </form>
    );
}
