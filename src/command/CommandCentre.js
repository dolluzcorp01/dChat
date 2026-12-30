// The command centre, F2, inside dChat and only for admins.
//
// THREE VIEWS BEHIND ONE RAIL ITEM, in the address as ?view=, so a view can
// be sent to somebody and back works: Overview, Presence report and Audit
// log. There was a fourth, the private chat review, and phase 5 removed it
// along with everything behind it. Nothing on this screen reads a message
// from a conversation the admin is not in.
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
    FiAlertTriangle, FiDownload, FiExternalLink, FiRefreshCw,
} from "react-icons/fi";
import { api } from "../api";
import { onSetupChanged } from "../realtime";
import useRefetchOnFocus from "../utils/useRefetchOnFocus";
import useExport from "../utils/useExport";
import Dropdown from "../chat/Dropdown";
import DateField from "../utils/DateField";
import "./CommandCentre.css";
import { whenExact, clock, dayShort } from "../utils/when";

const VIEWS = [
    { value: "overview", label: "Overview" },
    { value: "presence", label: "Presence report" },
    { value: "audit", label: "Audit log" },
];

// ── THE INDIA DAY BUCKET, AND IT STAYS THAT WAY ──────────────────────────
// These two fill the From and To boxes, which are PURE DATES: they pick
// out rows, they are not moments, and nothing converts them. 330 is five
// and a half hours, and it is here on purpose rather than by oversight.
//
// The presence report counts a day in IST, in presence_day.js on the
// server, because that is the working day everybody at Dolluz keeps. A
// filter is only useful if it names the same days the rows were counted
// in, so a reader in New York filtering "yesterday" wants yesterday's
// Indian working day, not their own. Sir's rule 7 says so in as many
// words: report day buckets stay IST.
//
// Rule A, the reader's own zone, governs every MOMENT on this page - the
// audit row times, first online, last seen - and those go through
// utils/when.js, which does follow the device.
const IST_DAY_OFFSET_MINUTES = 330;
const istDay = (shiftMs = 0) =>
    new Date(Date.now() + IST_DAY_OFFSET_MINUTES * 60 * 1000 - shiftMs)
        .toISOString().slice(0, 10);

const today = () => istDay();
const daysAgo = (n) => istDay(n * 86400000);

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

    // AND AT ONCE WHEN ANOTHER ADMIN CHANGES SOMETHING. The poll above is
    // for numbers that drift; this is for the ones that jump, and waiting
    // half a minute to see your colleague's change is how two admins end
    // up making it twice.
    useEffect(() => onSetupChanged(null, load), [load]);
    useRefetchOnFocus(() => load());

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
    // ON by default. The smoke suite runs before every report and writes
    // more rows than any person does, so the first thing an admin sees is
    // the log without it. Nothing is deleted and nothing is hidden
    // quietly: the switch is right here, it says what it does, and it
    // carries into the spreadsheet.
    const [hideTest, setHideTest] = useState(true);
    const [state, setState] = useState(null);
    const [trouble, setTrouble] = useState("");
    const exporting = useExport();

    const load = useCallback(async () => {
        try {
            const search = new URLSearchParams({ from, to });
            if (action) search.set("action", action);
            if (!hideTest) search.set("hidetest", "0");
            setState(await api.get(`/api/v1/admin/audit?${search.toString()}`));
            setTrouble("");
        } catch (e) {
            setTrouble(e.message);
        }
    }, [action, from, to, hideTest]);

    useEffect(() => { load(); }, [load]);

    // The trail is where every admin action lands, so an action by anybody
    // else belongs at the top of it without a reload.
    useEffect(() => onSetupChanged(null, load), [load]);
    useRefetchOnFocus(() => load());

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

                {/* A real checkbox, not a styled div: it is reached by Tab,
                    toggled by Space and read out as a checkbox, all of
                    which come free and none of which a div has. */}
                <label className="dz-cc-check" htmlFor="dz-cc-hide-test">
                    <input
                        id="dz-cc-hide-test"
                        type="checkbox"
                        checked={hideTest}
                        onChange={(e) => setHideTest(e.target.checked)}
                    />
                    <span>Hide test data</span>
                </label>

                <button
                    type="button"
                    className="dz-cc-ghost"
                    disabled={exporting.busy}
                    onClick={() => {
                        const search = new URLSearchParams({ from, to });
                        if (action) search.set("action", action);
                        // The file matches the screen it was taken from,
                        // and says on its last line which of the two it is.
                        if (!hideTest) search.set("hidetest", "0");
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
                                {/* Named so the stylesheet can let these
                                    two wrap on a small window. Who holds
                                    email addresses and is the widest
                                    column on the table. */}
                                <td className="dz-cc-who">{r.who}</td>
                                <td>{r.action}</td>
                                <td className="dz-cc-target">{r.target}{r.target_id ? ` ${r.target_id}` : ""}</td>
                                <td>{r.client_name || ""}</td>
                                {/* Already in words, from the server. This
                                    used to print the stored JSON. */}
                                <td className="dz-cc-detail">{r.detail || ""}</td>
                                <td>{r.ip || ""}</td>
                            </tr>
                        ))}
                        {state && !state.rows.length && (
                            <tr><td colSpan={7} className="dz-cc-none">
                                {hideTest
                                    ? "Nothing recorded in that range. Test data is hidden: untick the box to include it."
                                    : "Nothing recorded in that range."}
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
