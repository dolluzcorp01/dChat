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
                <p className="dz-page-summary">
                    Raise an issue straight to Dolluz leadership and follow it to
                    closure. Dolluz leadership is told about every one, and every
                    update appears here.
                </p>
            </header>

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

                    {trouble && (
                        <p className="dz-esc-trouble" role="status">
                            <FiAlertTriangle aria-hidden="true" /> {trouble}
                        </p>
                    )}

                    {loading && <p className="dz-esc-empty">Loading escalations.</p>}

                    {!loading && list.length === 0 && (
                        <p className="dz-esc-empty">
                            {status === "all"
                                ? "Nothing has been escalated. Raise one on the right, or press Escalate on any message in a chat."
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

                <aside className="dz-esc-side">
                    {raising ? (
                        <RaiseForm
                            onCancel={() => setRaising(false)}
                            onDone={(made) => {
                                setRaising(false);
                                change("open", made.escalation_id);
                                load();
                            }}
                        />
                    ) : (
                        <div className="dz-esc-card">
                            <h2 className="dz-esc-card-title">Raise an escalation</h2>
                            <p className="dz-esc-card-note">
                                This is the one place an escalation is raised. Anybody can
                                raise one, client or Dolluz, and Dolluz leadership is told
                                about every single one.
                            </p>
                            <button
                                type="button"
                                className="dz-esc-primary"
                                onClick={() => setRaising(true)}
                            >
                                <FiPlus aria-hidden="true" /> Raise an escalation
                            </button>
                            <p className="dz-esc-card-foot">
                                {data && data.viewer && data.viewer.kind === "client"
                                    ? "Dolluz leadership is always told. You will see every update here."
                                    : "Dolluz leadership is always told, whoever raises it."}
                            </p>
                        </div>
                    )}
                </aside>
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
        // From the form on this page. There is no chat, so the team is the
        // answer to "where", and it is said in full.
        const place = item.client_name && item.team_name
            ? `${item.client_name} - ${item.team_name}`
            : (item.team_name || "");
        return place ? `${who} raised it in ${place}` : `${who} raised it`;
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

function RaiseForm({ onCancel, onDone }) {
    const [teams, setTeams] = useState([]);
    const [teamId, setTeamId] = useState("");
    const [title, setTitle] = useState("");
    const [urgency, setUrgency] = useState("normal");
    const [busy, setBusy] = useState(false);
    const [trouble, setTrouble] = useState("");
    const titleRef = useRef(null);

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

    const missing = !title.trim()
        ? "Say what the problem is"
        : !teamId
            ? "Pick which team this is about"
            : "";

    async function submit(e) {
        e.preventDefault();
        if (busy || missing) return;
        setBusy(true);
        setTrouble("");
        try {
            const answer = await api.post("/api/v1/escalations", {
                title: title.trim(),
                urgency,
                team_id: Number(teamId),
            });
            onDone(answer.escalation);
        } catch (err) {
            setTrouble(err.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="dz-esc-card" onSubmit={submit} noValidate>
            <h2 className="dz-esc-card-title">Raise an escalation</h2>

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

            {teams.length > 1 && (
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

            <span className="dz-label">Urgency</span>
            <div className="dz-chips" role="group" aria-label="Urgency">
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
                <button type="button" className="dz-esc-ghost" onClick={onCancel}>
                    Cancel
                </button>
                <button
                    type="submit"
                    className="dz-esc-primary"
                    disabled={Boolean(busy) || Boolean(missing)}
                >
                    <FiUser aria-hidden="true" />
                    {busy ? "Raising..." : "Raise escalation"}
                </button>
            </div>
            {missing && !trouble && <p className="dz-esc-missing">{missing}</p>}
            <p className="dz-esc-card-foot">
                Dolluz leadership is always told. The email says only that there is
                an escalation, never what it says.
            </p>
        </form>
    );
}
