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
// The same "5h 48m" the Escalations page writes, so an age reads the
// same on both screens.
import { spell } from "../escalations/Escalations";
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

            {view === "overview" && <Overview />}
            {view === "presence" && <Presence />}
            {view === "audit" && <Audit />}
        </div>
    );
}

// ── Overview ─────────────────────────────────────────────────────────────

function Overview() {
    // ── EVERY CLIENT AT ONCE ─────────────────────────────────────────────
    //
    // Pavithran, 31 December, Option B. The page used to show one client:
    // you pressed a tab, read that client, pressed the next. The question
    // an admin actually opens this page with is "is anything on fire
    // anywhere", and the old shape answered it one press at a time.
    //
    // WHY IT IS ONE REQUEST PER CLIENT. The overview route answers for one
    // client, and this round may not change a server route. So the page
    // asks it once for each client the admin may see, in parallel, and
    // joins the answers here. With three clients that is three requests on
    // a screen somebody opens once and leaves open. If the client list
    // ever grows past a dozen, one route change - the overview answering
    // for all of them - removes this entirely, and that is the moment to
    // make it, not before.
    const [first, setFirst] = useState(null);
    const [perClient, setPerClient] = useState({});
    const [trouble, setTrouble] = useState("");

    const load = useCallback(async () => {
        try {
            const head = await api.get("/api/v1/admin/overview");
            setFirst(head);
            setTrouble("");

            const rest = await Promise.all(
                (head.clients || []).map((c) =>
                    api.get(`/api/v1/admin/overview?client=${encodeURIComponent(c.client_id)}`)
                        .then((answer) => [c.client_id, answer])
                        // ONE CLIENT FAILING MUST NOT EMPTY THE PAGE. The
                        // card still draws with the numbers the first
                        // answer gave; only its people and escalations go
                        // missing, and they go missing quietly.
                        .catch(() => [c.client_id, null])
                )
            );
            setPerClient(Object.fromEntries(rest));
        } catch (e) {
            setTrouble(e.message);
        }
    }, []);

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
    if (!first) return <p className="dz-cc-empty">Loading.</p>;
    if (!first.clients.length) {
        return (
            <p className="dz-cc-empty">
                You have not been granted any client. Ask a super admin to widen
                your scope in dAdmin.
            </p>
        );
    }

    const clients = first.clients;
    const partOf = (id) => perClient[id] || null;
    const peopleOf = (id) => (partOf(id) ? partOf(id).people : []);

    // Every open escalation on every client the admin may see, oldest
    // first, because the oldest is the one somebody has been waiting on.
    const everything = [];
    for (const c of clients) {
        const part = partOf(c.client_id);
        if (!part) continue;
        for (const e of part.escalations || []) {
            everything.push({ ...e, client_id: c.client_id, client_name: c.name });
        }
    }
    everything.sort((a, b) => new Date(a.raised_time) - new Date(b.raised_time));

    const minutesSince = (when) =>
        Math.max(0, Math.round((Date.now() - new Date(when)) / 60000));

    return (
        <>
            {/* ONE PANEL, ONE BLOCK A CLIENT. Pavithran, 31 December:
                the client cards went, Right now took the top of the
                page, and then a slip of mine drew the escalation list
                again under every client - which is the shape he wanted.
                So that is the shape, properly: each client's own people,
                then that client's own open escalations under them, and
                no separate list of everybody's at the foot. An admin
                reads one client at a time and sees who is there and what
                is waiting on them together.

                SIDE BY SIDE, two or three across. Stacked full width,
                three clients ran down a page and a half with a band of
                empty paper beside every name. */}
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
                <div className="dz-cc-groups">
                {clients.map((c) => {
                    const rank = (pp) =>
                        (pp.status === "online" ? 0 : pp.status === "away" ? 1 : 2);
                    const rows = [...peopleOf(c.client_id)].sort(
                        (a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name))
                    );
                    // This client's own, oldest first: the oldest is the
                    // one somebody has been waiting on.
                    const open = everything.filter(
                        (e) => String(e.client_id) === String(c.client_id)
                    );
                    return (
                        <div className="dz-cc-group" key={c.client_id}>
                            <h3 className="dz-cc-group-name">{c.name}</h3>
                            <ul className="dz-cc-people">
                                {rows.map((pp) => (
                                    <li key={pp.member_key}>
                                        <span className={`dz-dot dz-dot--${pp.status}`} aria-hidden="true" />
                                        <span className="dz-cc-person-name">{pp.name}</span>
                                        <span className="dz-cc-person-side">{pp.side}</span>
                                        <span className="dz-cc-person-hours">
                                            {pp.side === "Client"
                                                ? pp.status
                                                : (pp.online_today
                                                    ? `${pp.status} - ${pp.online_today} today`
                                                    : pp.status)}
                                        </span>
                                    </li>
                                ))}
                                {!rows.length && (
                                    <li className="dz-cc-none">Nobody is mapped to this client yet.</li>
                                )}
                            </ul>

                            <div className="dz-cc-subpanel">
                                <h4 className="dz-cc-subpanel-title">Open escalations</h4>
                                <ul className="dz-cc-escalations">
                                    {open.map((e) => (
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
                                            <span className="dz-cc-age">{spell(minutesSince(e.raised_time))}</span>
                                            <span className="dz-cc-escalation-title">{e.title}</span>
                                            <span className="dz-cc-escalation-who">
                                                {e.raised_by} in {e.team_name}
                                            </span>
                                        </li>
                                    ))}
                                    {!open.length && (
                                        <li className="dz-cc-none">Nothing is open for this client.</li>
                                    )}
                                </ul>
                            </div>
                        </div>
                    );
                })}
                </div>
                <p className="dz-cc-note">Clients never show hours here.</p>
            </section>

            {/* ARCHIVED, READ ONLY AND SAID IN ONE LINE. F2 page 6 draws a
                count and a View archived button. dChat cannot count them
                without a new route and must not archive anything, so the
                line says what archiving means and points at the one place
                it happens. */}
            <p className="dz-cc-archived">
                Archived teams keep their history read-only and the client loses
                access. Teams are archived in dAdmin.
            </p>

            <section className="dz-cc-panel">
                <h2 className="dz-cc-panel-title">Setup lives in dAdmin</h2>
                <p className="dz-cc-note">
                    Teams, members, invites and settings are managed in dAdmin.
                </p>
                <a
                    className="dz-cc-out"
                    // This link used to point at a lower case path with
                    // a slash in it, which dAdmin has no route for: its
                    // page is dChat_Teams. Found on 31 December while
                    // giving the cards their own links out.
                    href={`${first.setupUrl}/dChat_Teams`}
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
                    {/* The four figures, in the same block the overview
                        draws a client in. Online carries a green dot and
                        away an amber one: the two colours this app uses
                        for those words everywhere else. */}
                    <div className="dz-cc-figures">
                        <Figure label="Online, avg per day" value={state.figures.avg_online} tone="online" />
                        <Figure label="Away, avg per day" value={state.figures.avg_away} tone="away" />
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
                                {state.rows.map((r) => {
                                    // "Online now" and "Away now" come down
                                    // as words rather than a time, and they
                                    // are the two cells in the table worth
                                    // catching an eye: that person is there
                                    // as the admin reads it.
                                    const live = typeof r.last_seen === "string" && /now$/.test(r.last_seen)
                                        ? (/^Away/.test(r.last_seen) ? "away" : "online")
                                        : "";
                                    return (
                                        <tr key={`${r.member_key}-${r.date}`}>
                                            <td className="dz-cc-td-name">{r.name}</td>
                                            <td>
                                                {r.role && (
                                                    <span className={`dz-cc-role${r.role === "Client" ? " is-client" : ""}`}>
                                                        {r.role}
                                                    </span>
                                                )}
                                            </td>
                                            <td>{dayShort(r.date)}</td>
                                            <td>{clock(r.first_online)}</td>
                                            <td>
                                                {live
                                                    ? (
                                                        <span className={`dz-cc-live is-${live}`}>
                                                            <i className="dz-cc-livedot" aria-hidden="true" />
                                                            {r.last_seen}
                                                        </span>
                                                    )
                                                    : clock(r.last_seen)}
                                            </td>
                                            <td className={hours(r.online) ? "dz-cc-td-online" : ""}>{r.online}</td>
                                            <td className={hours(r.away) ? "dz-cc-td-away" : ""}>{r.away}</td>
                                        </tr>
                                    );
                                })}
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

// Is there anything in an hours cell? Nothing, a dash and "0m" all mean
// no time at all, and a zero painted green or amber reads as if it were
// a figure worth noticing.
function hours(text) {
    const word = String(text == null ? "" : text).trim();
    if (!word || word === "-") return false;
    return /[1-9]/.test(word);
}

// THE SAME BLOCK THE OVERVIEW USES: a quiet outline, the label above in
// small capitals, the figure under it. Pavithran, 31 December: the
// presence report had to look like the other two views, and four tinted
// boxes in a row did not. The colour that is left is the dot, which is
// the one this app already uses for online and away.
function Figure({ label, value, tone }) {
    return (
        <div className="dz-cc-figurecard">
            <span className="dz-cc-figurelabel">
                {tone === "online" || tone === "away"
                    ? <span className={`dz-dot dz-dot--${tone}`} aria-hidden="true" />
                    : null}
                {label}
            </span>
            <span className="dz-cc-figurevalue">{value}</span>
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
