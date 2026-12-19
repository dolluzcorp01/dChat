// The command centre, F2, inside dChat and only for admins.
//
// FOUR VIEWS BEHIND ONE RAIL ITEM, in the address as ?view=, so a view can
// be sent to somebody and back works: Overview, Presence report, Audit log,
// and the private chat review.
//
// WHAT IS HERE AND WHAT LINKS OUT. The frozen F2 set also draws Members and
// alignment, Clients and workspaces, and Settings. All three are already
// built in dAdmin, which owns setup for the whole suite, so this screen
// links to them rather than growing a second copy that changes the same
// rows with different rules. The link says where it goes.
//
// NOTHING ON THIS SCREEN IS A PERMISSION. The server answers 404 to
// everybody who is not an admin, including for the routes behind these
// buttons, so somebody who forced this component to render would see four
// empty panels.

import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
    FiAlertTriangle, FiDownload, FiExternalLink, FiEye, FiRefreshCw,
} from "react-icons/fi";
import { api, downloadFile } from "../api";
import Dropdown from "../chat/Dropdown";
import "./CommandCentre.css";
import { when, whenExact, clock } from "../utils/when";

const VIEWS = [
    { value: "overview", label: "Overview" },
    { value: "presence", label: "Presence report" },
    { value: "audit", label: "Audit log" },
    { value: "review", label: "Private chat review" },
];

const today = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() + 330 * 60 * 1000 - n * 86400000).toISOString().slice(0, 10);

export default function CommandCentre() {
    const [params, setParams] = useSearchParams();
    const view = VIEWS.some((v) => v.value === params.get("view")) ? params.get("view") : "overview";

    const change = (key, value) => {
        const next = new URLSearchParams(params);
        if (!value) next.delete(key);
        else next.set(key, String(value));
        setParams(next, { replace: true });
    };

    return (
        <div className="dz-page dz-cc">
            <header className="dz-page-head">
                <h1 className="dz-page-title">Command centre</h1>
                <p className="dz-page-summary">
                    Admins only. Clients and employees never see this page. A sub admin
                    sees only the clients and teams they have been granted.
                </p>
            </header>

            <div className="dz-chips" role="group" aria-label="View">
                {VIEWS.map((v) => (
                    <button
                        key={v.value}
                        type="button"
                        className={`dz-chip${view === v.value ? " is-on" : ""}`}
                        aria-pressed={view === v.value}
                        onClick={() => change("view", v.value)}
                    >
                        {v.label}
                    </button>
                ))}
            </div>

            {view === "overview" && <Overview params={params} change={change} />}
            {view === "presence" && <Presence />}
            {view === "audit" && <Audit />}
            {view === "review" && <Review />}
        </div>
    );
}

// ── Overview ─────────────────────────────────────────────────────────────

function Overview({ params, change }) {
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");
    const client = params.get("client") || "";

    const load = useCallback(async () => {
        try {
            const answer = await api.get(
                `/api/v1/admin/overview${client ? `?client=${encodeURIComponent(client)}` : ""}`
            );
            setState(answer);
            setTrouble("");
        } catch (e) {
            setTrouble(e.message);
        }
    }, [client]);

    useEffect(() => { load(); }, [load]);

    // Every thirty seconds, because this is the screen somebody leaves open
    // to watch a day. Not a socket: there is no single event that means
    // "the overview changed", and a poll that is honest about its interval
    // beats a live number that quietly stops moving.
    useEffect(() => {
        const t = setInterval(load, 30000);
        return () => clearInterval(t);
    }, [load]);

    if (trouble) return <p className="dz-cc-trouble" role="status">{trouble}</p>;
    if (!state) return <p className="dz-cc-empty">Loading.</p>;
    if (!state.clients.length) {
        return (
            <p className="dz-cc-empty">
                You have not been granted any client. A sub admin with no grants
                administers nothing, which is the correct starting point. Ask a super
                admin to widen your scope in dAdmin.
            </p>
        );
    }

    return (
        <>
            <div className="dz-cc-clients" role="group" aria-label="Client">
                {state.clients.map((c) => (
                    <button
                        key={c.client_id}
                        type="button"
                        className={`dz-cc-client${state.chosen === c.client_id ? " is-on" : ""}`}
                        aria-pressed={state.chosen === c.client_id}
                        onClick={() => change("client", c.client_id)}
                    >
                        <span className="dz-cc-client-name">{c.name}</span>
                        <span className="dz-cc-client-sub">
                            {`${c.teams} team${c.teams === 1 ? "" : "s"}`}
                            {c.open_escalations
                                ? ` \u00b7 ${c.open_escalations} open`
                                : ""}
                        </span>
                    </button>
                ))}
            </div>

            <div className="dz-cc-grid">
                <section className="dz-cc-panel">
                    <h2 className="dz-cc-panel-title">
                        Right now
                        <button
                            type="button"
                            className="dz-cc-refresh"
                            onClick={load}
                            title="Check again"
                            aria-label="Check again"
                        >
                            <FiRefreshCw aria-hidden="true" />
                        </button>
                    </h2>
                    <ul className="dz-cc-people">
                        {state.people.map((p) => (
                            <li key={p.member_key}>
                                <span className={`dz-dot dz-dot--${p.status}`} aria-hidden="true" />
                                <span className="dz-cc-person-name">{p.name}</span>
                                <span className="dz-cc-person-side">{p.side}</span>
                                <span className="dz-cc-person-hours">
                                    {p.side === "Client"
                                        ? p.status
                                        : (p.online_today
                                            ? `${p.status} - ${p.online_today} today`
                                            : p.status)}
                                </span>
                            </li>
                        ))}
                        {!state.people.length && (
                            <li className="dz-cc-none">Nobody is mapped to this client yet.</li>
                        )}
                    </ul>
                    <p className="dz-cc-note">
                        A client never has hours here. The F1 screens promise them an
                        online or away dot and nothing more, so no row is written.
                    </p>
                </section>

                <section className="dz-cc-panel">
                    <h2 className="dz-cc-panel-title">Escalations</h2>
                    <ul className="dz-cc-escalations">
                        {state.escalations.map((e) => (
                            <li key={e.escalation_id}>
                                <a className="dz-link" href={`/escalations?open=${e.escalation_id}`}>
                                    {e.reference}
                                </a>
                                <span className={`dz-cc-state dz-cc-state--${e.status}`}>
                                    {e.status}
                                </span>
                                {e.urgency === "urgent" && (
                                    <span className="dz-cc-urgent">
                                        <FiAlertTriangle aria-hidden="true" /> Urgent
                                    </span>
                                )}
                                <span className="dz-cc-escalation-title">{e.title}</span>
                                <span className="dz-cc-escalation-who">
                                    {e.raised_by} in {e.team_name}
                                </span>
                            </li>
                        ))}
                        {!state.escalations.length && (
                            <li className="dz-cc-none">Nothing open for this client.</li>
                        )}
                    </ul>
                    {/* UNDER the list, and labelled. Above it, with no
                        label, "Nothing has been acknowledged in the last
                        30 days" read as the empty state for the list
                        underneath, which was sitting there full. */}
                    <p className="dz-cc-figure">
                        <span className="dz-cc-figure-label">Time to acknowledge</span>
                        {state.figures.avg_acknowledge_minutes === null
                            ? "nothing acknowledged in the last 30 days"
                            : `${state.figures.avg_acknowledge_minutes} min on average, over ${state.figures.acknowledged_count} in 30 days`}
                    </p>
                </section>
            </div>

            <section className="dz-cc-panel">
                <h2 className="dz-cc-panel-title">Setup lives in dAdmin</h2>
                <p className="dz-cc-note">
                    Members and alignment, clients and workspaces, invites and the
                    dChat settings are all managed in dAdmin, which owns setup for the
                    whole suite. dChat shows what they decided and never changes it
                    from here, so the two can never disagree.
                </p>
                <a
                    className="dz-cc-out"
                    href={`${state.setupUrl}/dchat/teams`}
                    target="_blank"
                    rel="noreferrer"
                >
                    <FiExternalLink aria-hidden="true" /> Open dChat setup in dAdmin
                </a>
            </section>
        </>
    );
}

// ── Presence report ──────────────────────────────────────────────────────

function Presence() {
    const [from, setFrom] = useState(daysAgo(6));
    const [to, setTo] = useState(today());
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        setBusy(true);
        try {
            const answer = await api.get(`/api/v1/admin/presence?from=${from}&to=${to}`);
            setState(answer);
            setTrouble("");
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy(false);
        }
    }, [from, to]);

    useEffect(() => { load(); }, [load]);

    return (
        <>
            <div className="dz-cc-filters">
                <label className="dz-cc-field">
                    <span className="dz-label">From</span>
                    <input type="date" className="dz-input" value={from} max={to}
                        onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="dz-cc-field">
                    <span className="dz-label">To</span>
                    <input type="date" className="dz-input" value={to} min={from} max={today()}
                        onChange={(e) => setTo(e.target.value)} />
                </label>
                <button type="button" className="dz-cc-ghost" onClick={load} disabled={busy}>
                    {busy ? "Reading..." : "Apply"}
                </button>
                <button
                    type="button"
                    className="dz-cc-ghost"
                    onClick={() => downloadFile(`/api/v1/admin/presence.xlsx?from=${from}&to=${to}`)}
                >
                    <FiDownload aria-hidden="true" /> Export to Excel
                </button>
            </div>

            {trouble && <p className="dz-cc-trouble" role="alert">{trouble}</p>}

            {state && (
                <>
                    <div className="dz-cc-figures">
                        <Figure label="Online, avg per day" value={state.figures.avg_online} />
                        <Figure label="Away, avg per day" value={state.figures.avg_away} />
                        <Figure label="People" value={state.figures.people} />
                        <Figure label="Days with data" value={state.figures.days} />
                    </div>

                    <div className="dz-cc-tablewrap">
                        <table className="dz-cc-table">
                            <thead>
                                <tr>
                                    <th>Person</th><th>Role</th><th>Date</th>
                                    <th>First online</th><th>Last seen</th>
                                    <th>Total online</th><th>Away</th>
                                </tr>
                            </thead>
                            <tbody>
                                {state.rows.map((r) => (
                                    <tr key={`${r.member_key}-${r.date}`}>
                                        <td>{r.name}</td>
                                        <td>{r.role}</td>
                                        <td>{r.date}</td>
                                        <td>{clock(r.first_online)}</td>
                                        <td>
                                            {typeof r.last_seen === "string" && /now$/.test(r.last_seen)
                                                ? r.last_seen
                                                : clock(r.last_seen)}
                                        </td>
                                        <td>{r.online}</td>
                                        <td>{r.away}</td>
                                    </tr>
                                ))}
                                {!state.rows.length && (
                                    <tr><td colSpan={7} className="dz-cc-none">
                                        No hours recorded in that range. The rollup starts
                                        filling the first time somebody signs in after
                                        handover 018 is run.
                                    </td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>

                    <p className="dz-cc-note">{state.note}</p>
                </>
            )}
        </>
    );
}

function Figure({ label, value }) {
    return (
        <div className="dz-cc-figurecard">
            <span className="dz-cc-figurevalue">{value}</span>
            <span className="dz-cc-figurelabel">{label}</span>
        </div>
    );
}

// ── Audit log ────────────────────────────────────────────────────────────

function Audit() {
    const [action, setAction] = useState("");
    const [from, setFrom] = useState(daysAgo(29));
    const [to, setTo] = useState(today());
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");

    const load = useCallback(async () => {
        try {
            const search = new URLSearchParams({ from, to });
            if (action) search.set("action", action);
            setState(await api.get(`/api/v1/admin/audit?${search.toString()}`));
            setTrouble("");
        } catch (e) {
            setTrouble(e.message);
        }
    }, [action, from, to]);

    useEffect(() => { load(); }, [load]);

    const options = [{ value: "", label: "Every action" },
        ...((state && state.actions) || [])];

    return (
        <>
            <div className="dz-cc-filters">
                <div className="dz-cc-field">
                    <Dropdown
                        id="dz-cc-action"
                        label="Action"
                        value={action}
                        onChange={setAction}
                        options={options}
                    />
                </div>
                <label className="dz-cc-field">
                    <span className="dz-label">From</span>
                    <input type="date" className="dz-input" value={from} max={to}
                        onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="dz-cc-field">
                    <span className="dz-label">To</span>
                    <input type="date" className="dz-input" value={to} min={from}
                        onChange={(e) => setTo(e.target.value)} />
                </label>
                <button
                    type="button"
                    className="dz-cc-ghost"
                    onClick={() => {
                        const search = new URLSearchParams({ from, to });
                        if (action) search.set("action", action);
                        downloadFile(`/api/v1/admin/audit.xlsx?${search.toString()}`);
                    }}
                >
                    <FiDownload aria-hidden="true" /> Export
                </button>
            </div>

            {trouble && <p className="dz-cc-trouble" role="alert">{trouble}</p>}

            <div className="dz-cc-tablewrap">
                <table className="dz-cc-table">
                    <thead>
                        <tr>
                            <th>Time</th><th>Who</th><th>Action</th>
                            <th>Target</th><th>Client</th><th>Detail</th><th>IP</th>
                        </tr>
                    </thead>
                    <tbody>
                        {state && state.rows.map((r) => (
                            <tr key={r.audit_id}>
                                <td>{whenExact(r.when)}</td>
                                <td>{r.who}</td>
                                <td>{r.action}</td>
                                <td>{r.target}{r.target_id ? ` ${r.target_id}` : ""}</td>
                                <td>{r.client_name || ""}</td>
                                <td className="dz-cc-detail">
                                    {r.detail ? Object.entries(r.detail)
                                        .map(([k, v]) => `${k}: ${v}`).join(", ") : ""}
                                </td>
                                <td>{r.ip || ""}</td>
                            </tr>
                        ))}
                        {state && !state.rows.length && (
                            <tr><td colSpan={7} className="dz-cc-none">
                                Nothing recorded in that range.
                            </td></tr>
                        )}
                    </tbody>
                </table>
            </div>

            <p className="dz-cc-note">
                Every sensitive act, kept for ever and never changed: the database
                refuses an update or a delete on this table. A row holds identifiers,
                counts and the reason somebody gave. It never holds message text, a
                file name or anything about a patient.
            </p>
        </>
    );
}

// ── Private chat review ──────────────────────────────────────────────────

function Review() {
    // TWO LISTS, NOT TWO NUMBERS. This screen used to ask an admin to
    // type a "Chat id" and an "Escalation id". Neither number is shown
    // anywhere a person reads, so the only way to fill the form in was
    // to go and look in the database.
    const [escalations, setEscalations] = useState(null);   // null while loading
    const [escalationId, setEscalationId] = useState("");
    const [chats, setChats] = useState(null);
    const [conversationId, setConversationId] = useState("");
    const [reason, setReason] = useState("");
    const [request, setRequest] = useState(null);
    const [session, setSession] = useState(null);
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let gone = false;
        api.get("/api/v1/admin/dm-review/escalations")
            .then((d) => { if (!gone) setEscalations(d.escalations || []); })
            .catch((e) => { if (!gone) { setEscalations([]); setTrouble(e.message); } });
        return () => { gone = true; };
    }, []);

    // The chat list belongs to the escalation, so picking a different
    // escalation clears whatever chat was picked under the old one.
    useEffect(() => {
        setConversationId("");
        if (!escalationId) { setChats(null); return; }
        let gone = false;
        setChats(null);
        api.get(`/api/v1/admin/dm-review/escalations/${escalationId}/chats`)
            .then((d) => { if (!gone) setChats(d.chats || []); })
            .catch((e) => { if (!gone) { setChats([]); setTrouble(e.message); } });
        return () => { gone = true; };
    }, [escalationId]);

    const missing = escalations === null
        ? "Loading the open escalations"
        : !escalations.length
            ? "There is no open escalation. A private chat can only be read for one"
            : !escalationId
                ? "Pick the escalation this is for"
                : chats === null
                    ? "Loading the chats in that team"
                    : !chats.length
                        ? "That escalation's team has no one to one chat to read"
                        : !conversationId
                            ? "Pick which chat"
                            : reason.trim().length < 5
                                ? "Write the reason, in at least a few words"
                                : "";

    async function ask() {
        if (busy || missing) return;
        setBusy(true);
        setTrouble("");
        try {
            setRequest(await api.post("/api/v1/admin/dm-review", {
                conversation_id: Number(conversationId),
                escalation_id: Number(escalationId),
                reason: reason.trim(),
            }));
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function open() {
        if (busy || !request) return;
        setBusy(true);
        setTrouble("");
        try {
            setSession(await api.post(`/api/v1/admin/dm-review/${request.request_id}/open`, {}));
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function close() {
        if (!request || !session) return;
        try {
            await api.post(`/api/v1/admin/dm-review/${request.request_id}/close`,
                { session_id: session.session_id });
        } catch (e) {
            // Closing is a courtesy to the record, not a permission. If it
            // fails the opening is still logged, which is the part that
            // matters, so the screen closes anyway.
        }
        setSession(null);
        setRequest(null);
        setReason("");
    }

    return (
        <div className="dz-cc-grid">
            <section className="dz-cc-panel">
                <h2 className="dz-cc-panel-title">Open a private chat for review</h2>
                <p className="dz-cc-note">
                    One to one chats are private. You can read one only for an open
                    escalation, and only with a reason. The two people are told that a
                    review was asked for; they are not shown your reason. Every opening
                    goes into the audit log with your name and cannot be removed.
                </p>

                <Dropdown
                    id="dz-cc-esc"
                    label="Which escalation"
                    value={escalationId}
                    onChange={setEscalationId}
                    options={(escalations || []).map((e) => ({
                        value: String(e.escalation_id),
                        label: `${e.reference} - ${e.title}`,
                        hint: `${e.client_name} - ${e.team_name}`
                            + (e.urgency === "urgent" ? " - urgent" : ""),
                    }))}
                    placeholder={escalations === null
                        ? "Loading"
                        : escalations.length
                            ? "Pick an open escalation"
                            : "No open escalation"}
                    disabled={!escalations || !escalations.length}
                />

                <Dropdown
                    id="dz-cc-conv"
                    label="Which chat"
                    value={conversationId}
                    onChange={setConversationId}
                    options={(chats || []).map((c) => ({
                        value: String(c.conversation_id),
                        label: c.label,
                        hint: c.last_message_time
                            ? `last message ${when(c.last_message_time)}`
                            : "no messages yet",
                    }))}
                    placeholder={!escalationId
                        ? "Pick the escalation first"
                        : chats === null
                            ? "Loading"
                            : chats.length
                                ? "Pick the one to one chat"
                                : "No one to one chat in that team"}
                    disabled={!escalationId || !chats || !chats.length}
                />
                <p className="dz-cc-hint">
                    Only the one to one chats in that escalation's team, and never
                    one you are in yourself: you can simply open that.
                </p>

                <label className="dz-label" htmlFor="dz-cc-reason">Reason (required)</label>
                <textarea
                    id="dz-cc-reason"
                    className="dz-cc-textarea"
                    rows={3}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="What you are trying to establish."
                />

                {trouble && <p className="dz-cc-trouble" role="alert">{trouble}</p>}

                {!request ? (
                    <>
                        <button
                            type="button"
                            className="dz-cc-primary"
                            onClick={ask}
                            disabled={busy || Boolean(missing)}
                        >
                            {busy ? "Asking..." : "Ask to review"}
                        </button>
                        {missing && <p className="dz-cc-missing">{missing}</p>}
                    </>
                ) : (
                    <>
                        <p className="dz-cc-figure">
                            {request.status === "approved"
                                ? "Approved. You can open it read only."
                                : `Asked. The two people have ${request.waitHours} hours to answer. For an urgent escalation you can open it anyway after that.`}
                        </p>
                        <button type="button" className="dz-cc-primary" onClick={open} disabled={busy}>
                            <FiEye aria-hidden="true" /> {busy ? "Opening..." : "Open read only"}
                        </button>
                    </>
                )}
            </section>

            <section className="dz-cc-panel">
                <h2 className="dz-cc-panel-title">Private chat</h2>
                {!session ? (
                    <p className="dz-cc-none">Nothing is open.</p>
                ) : (
                    <>
                        <p className="dz-cc-readonly">{session.notice}</p>
                        <p className="dz-cc-note">Between {session.between.join(" and ")}.</p>
                        <ul className="dz-cc-review">
                            {session.messages.map((m) => (
                                <li key={m.message_id}>
                                    <span className="dz-cc-review-who">
                                        {m.who}
                                        <time>{when(m.created_time)}</time>
                                    </span>
                                    <span
                                        className="dz-cc-review-body"
                                        /* The server renders the markup from stored
                                           text and never accepts HTML from a browser,
                                           which is what makes this safe here. See the
                                           header of utils/messages.js. */
                                        dangerouslySetInnerHTML={{ __html: m.body_html || "" }}
                                    />
                                    {m.attachment_count > 0 && (
                                        <span className="dz-cc-review-files">
                                            {m.attachment_count} file
                                            {m.attachment_count === 1 ? "" : "s"}, not shown here
                                        </span>
                                    )}
                                </li>
                            ))}
                            {!session.messages.length && (
                                <li className="dz-cc-none">This chat has no messages.</li>
                            )}
                        </ul>
                        <button type="button" className="dz-cc-ghost" onClick={close}>
                            Close the review
                        </button>
                    </>
                )}
            </section>
        </div>
    );
}
