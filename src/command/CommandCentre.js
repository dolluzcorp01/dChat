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
import { api } from "../api";
import useExport from "../utils/useExport";
import Dropdown from "../chat/Dropdown";
import { getSocket } from "../realtime";
import DateField from "../utils/DateField";
import "./CommandCentre.css";
import { when, whenExact, clock, dayShort, transcriptWhen } from "../utils/when";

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
    // Nothing is downloaded by having this on screen. See utils/useExport.
    const exporting = useExport();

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
                <DateField id="dz-cc-presence-from" label="From" value={from} max={to} onChange={setFrom} />
                <DateField id="dz-cc-presence-to" label="To" value={to} min={from} max={today()} onChange={setTo} />
                <button type="button" className="dz-cc-ghost" onClick={load} disabled={busy}>
                    {busy ? "Reading..." : "Apply"}
                </button>
                <button
                    type="button"
                    className="dz-cc-ghost"
                    disabled={exporting.busy}
                    onClick={() => exporting.run(`/api/v1/admin/presence.xlsx?from=${from}&to=${to}`)}
                >
                    <FiDownload aria-hidden="true" />
                    {exporting.busy ? "Building the file..." : "Export to Excel"}
                </button>
            </div>

            {trouble && <p className="dz-cc-trouble" role="alert">{trouble}</p>}
            {exporting.trouble && (
                <p className="dz-cc-trouble" role="alert">{exporting.trouble}</p>
            )}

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
                                        <td>{dayShort(r.date)}</td>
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
    const exporting = useExport();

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
                <DateField id="dz-cc-audit-from" label="From" value={from} max={to} onChange={setFrom} />
                <DateField id="dz-cc-audit-to" label="To" value={to} min={from} onChange={setTo} />
                <button
                    type="button"
                    className="dz-cc-ghost"
                    disabled={exporting.busy}
                    onClick={() => {
                        const search = new URLSearchParams({ from, to });
                        if (action) search.set("action", action);
                        exporting.run(`/api/v1/admin/audit.xlsx?${search.toString()}`);
                    }}
                >
                    <FiDownload aria-hidden="true" />
                    {exporting.busy ? "Building the file..." : "Export"}
                </button>
            </div>

            {trouble && <p className="dz-cc-trouble" role="alert">{trouble}</p>}
            {exporting.trouble && (
                <p className="dz-cc-trouble" role="alert">{exporting.trouble}</p>
            )}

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
                                {/* Already in words, from the server. This
                                    used to print the stored JSON. */}
                                <td className="dz-cc-detail">{r.detail || ""}</td>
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
    const [review, setReview] = useState(null);     // the row being read now
    const [said, setSaid] = useState("");           // "Asked." under the form
    const [session, setSession] = useState(null);
    const [tick, setTick] = useState(0);            // one a second, for the countdown
    const [trouble, setTrouble] = useState("");
    const [busy, setBusy] = useState(false);
    // EVERY REQUEST THIS ADMIN HAS MADE, from the server. Asking for a
    // review used to leave nothing behind: reload the page and there was
    // no sign it had ever happened. This list is the record, so it
    // survives a reload, a sign-out and a different machine.
    const [mine, setMine] = useState(null);

    const loadMine = useCallback(async () => {
        try {
            const got = await api.get("/api/v1/admin/dm-review");
            setMine(got.reviews || []);
            return got.reviews || [];
        } catch (e) {
            setMine([]);
            return [];
        }
    }, []);

    useEffect(() => { loadMine(); }, [loadMine]);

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
        // Picking a new escalation means starting a new request, so the
        // "Asked." line from the last one goes. Clearing the box does
        // not, because that is what asking itself does.
        if (escalationId) setSaid("");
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
            await api.post("/api/v1/admin/dm-review", {
                conversation_id: Number(conversationId),
                escalation_id: Number(escalationId),
                reason: reason.trim(),
            });
            // THE FORM GOES BACK TO EMPTY. What happens next happens on
            // the row below: having the same request in two places, one
            // of them a form, made it look like two requests.
            setEscalationId("");
            setConversationId("");
            setReason("");
            setSaid("Asked. It is in your list below.");
            loadMine();
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function open(which) {
        const row = which || review;
        if (busy || !row || !row.may_open) return;
        setBusy(true);
        setTrouble("");
        try {
            if (which) setReview(which);
            setSession(await api.post(`/api/v1/admin/dm-review/${row.request_id}/open`, {}));
            loadMine();
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function close() {
        if (!review || !session) return;
        try {
            await api.post(`/api/v1/admin/dm-review/${review.request_id}/close`,
                { session_id: session.session_id });
        } catch (e) {
            // Closing is a courtesy to the record, not a permission. If it
            // fails the opening is still logged, which is the part that
            // matters, so the screen closes anyway.
        }
        setSession(null);
        setReview(null);
        setReason("");
        loadMine();
    }

    // ── Watching the list move ───────────────────────────────────────────
    // The two people answer on their own screens, which may be minutes
    // later. The list has to move by itself: the socket brings the news, a
    // slow poll stands behind it so a dropped connection cannot leave an
    // admin staring at "Waiting" for ever, and a one second tick runs the
    // countdowns in between.
    useEffect(() => {
        const socket = getSocket();
        if (!socket) return undefined;
        const again = () => loadMine();
        const events = [
            "dm_review:requested", "dm_review:answered",
            "dm_review:opened", "dm_review:closed",
        ];
        events.forEach((name) => socket.on(name, again));
        return () => events.forEach((name) => socket.off(name, again));
    }, [loadMine]);

    useEffect(() => {
        const poll = setInterval(loadMine, 20000);
        return () => clearInterval(poll);
    }, [loadMine]);

    // One second is the only honest step for a countdown. It runs only
    // while something is actually counting down.
    const counting = (mine || []).some(
        (r) => r.word === "Waiting" || (r.session && r.session.open_now)
    );
    useEffect(() => {
        if (!counting) return undefined;
        const timer = setInterval(() => setTick((n) => n + 1), 1000);
        return () => clearInterval(timer);
    }, [counting]);

    // Seconds, as they stand this second, and the moment a countdown
    // reaches zero the server is asked again: the browser's clock decides
    // what to draw, never what is allowed.
    const leftOn = (r) => Math.max(0, (Number(r.seconds_left) || 0) - tick);
    const openLeftOn = (r) => Math.max(
        0, (Number(r.session && r.session.seconds_open_left) || 0) - tick
    );
    useEffect(() => {
        const crossed = (mine || []).some(
            (r) => (r.word === "Waiting" && Number(r.seconds_left) > 0 && leftOn(r) === 0)
                || (r.session && r.session.open_now && openLeftOn(r) === 0)
        );
        if (crossed) loadMine();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tick]);

    // A session that closed itself. The two people's banner goes at the
    // same moment, from the same event.
    useEffect(() => {
        if (!session) return undefined;
        const socket = getSocket();
        if (!socket) return undefined;
        const ended = (payload) => {
            if (!payload || Number(payload.session_id) === Number(session.session_id)) {
                setSession(null);
                setTrouble("That review closed itself. Its time was up.");
            }
        };
        socket.on("dm_review:closed", ended);
        return () => socket.off("dm_review:closed", ended);
    }, [session]);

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

                <button
                    type="button"
                    className="dz-cc-primary"
                    onClick={ask}
                    disabled={busy || Boolean(missing)}
                >
                    {busy ? "Asking..." : "Ask to review"}
                </button>
                {said && <p className="dz-cc-figure">{said}</p>}
                {missing && !said && <p className="dz-cc-missing">{missing}</p>}
            </section>

            <section className="dz-cc-panel dz-cc-panel--wide">
                <h2 className="dz-cc-panel-title">Your review requests</h2>
                <p className="dz-cc-note">
                    Everything you have asked to read in the last 30 days, and what
                    became of it. Only your own: another admin's request belongs to
                    the reason they gave, not to yours.
                </p>

                {mine === null ? (
                    <p className="dz-cc-none">Loading.</p>
                ) : !mine.length ? (
                    <p className="dz-cc-none">You have not asked to read any chat.</p>
                ) : (
                    <ul className="dz-rv-list">
                        {mine.map((r) => (
                            <li key={r.request_id} className={`dz-rv-row is-${r.word.toLowerCase().split(" ")[0]}`}>
                                <div className="dz-rv-row-main">
                                    <strong>{r.reference}</strong>
                                    <span className="dz-rv-row-who">
                                        {r.people.map((p) => p.name).join(" and ")}
                                    </span>
                                    <span className="dz-rv-row-when">Asked {when(r.asked_time)}</span>
                                    {r.window && (
                                        <span className="dz-rv-row-when">{r.window.words}</span>
                                    )}
                                </div>

                                <div className="dz-rv-row-state">
                                    <span className={`dz-rv-pill is-${r.word.toLowerCase().split(" ")[0]}`}>{r.word}</span>
                                    <span className="dz-rv-row-note">
                                        {r.word === "Waiting"
                                            ? `Waiting for ${r.waiting_on.join(" and ")}`
                                                + (r.urgency === "urgent"
                                                    ? (r.may_override || leftOn(r) === 0
                                                        ? ". Nobody answered in time, so you can open it anyway."
                                                        : `, ${Math.floor(leftOn(r) / 60)}m ${leftOn(r) % 60}s until you could open it anyway`)
                                                    : "")
                                            : r.word === "Declined"
                                                ? `${r.declined_by.join(" and ")} said no`
                                                : r.word === "Open"
                                                    ? `Being read now, closes in ${Math.ceil(openLeftOn(r) / 60)} min`
                                                    : r.word === "Expired"
                                                        ? "Its time ran out and it closed itself"
                                                        : r.word === "Closed"
                                                            ? `Read and closed, ${r.session.messages_shown} messages`
                                                            : "Both of them allowed it"}
                                    </span>
                                </div>

                                {r.may_open && !(r.session && r.session.open_now) && (
                                    <button
                                        type="button"
                                        className="dz-cc-primary dz-rv-row-open"
                                        onClick={() => open(r)}
                                        disabled={busy}
                                    >
                                        <FiEye aria-hidden="true" /> Open read only
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="dz-cc-panel dz-cc-panel--wide">
                <h2 className="dz-cc-panel-title">Private chat</h2>
                {!session ? (
                    <p className="dz-cc-none">Nothing is open.</p>
                ) : (
                    <>
                        {/* THE SLICE, said before the messages. A review is
                            for one escalation, so it shows the days around
                            that escalation and not the whole history of
                            two people's chat. */}
                        {session.window && (
                            <p className="dz-cc-window">{session.window.words}</p>
                        )}
                        <p className="dz-cc-readonly">{session.notice}</p>
                        <p className="dz-cc-note">Between {session.between.join(" and ")}.</p>
                        <ul className="dz-cc-review">
                            {session.messages.map((m) => (
                                <li key={m.message_id}>
                                    <span className="dz-cc-review-who">
                                        {m.who}
                                        <time>{transcriptWhen(m.created_time)}</time>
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
