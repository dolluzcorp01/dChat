// ============================================================================
//  INVITE PEOPLE - sir's F1 page 12, client side only.
//
//  A client lead - a client user whose row in dAdmin's Teams and Mapping has
//  "Can invite" ticked - invites colleagues on the same email domain into
//  this one team. Nobody else sees this panel at all, and a Dolluz employee
//  is never invited from here: their way in is Access Center plus the
//  announcement mail dAdmin sends.
//
//  THE SERVER DECIDES, NOT THIS FILE. The panel asks the server whether the
//  person may invite, which domains are allowed and how long a link lives,
//  and the server asks the same questions again on the way in. Untick the
//  box in dAdmin and the next send is refused even with this panel open.
//
//  THE DOMAIN REFUSAL IS SHOWN WHERE SIR DREW IT: under the box, naming the
//  address and the allowed domain, in sir's own words. A chip that cannot be
//  invited stays visible with its x, so it can be corrected rather than
//  silently dropped.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FiX, FiMail } from "react-icons/fi";

import { api } from "../api";
import { onSetupChanged } from "../realtime";
import useEscapeToClose from "../utils/useEscapeToClose";

// One address at a time, the same splitting a person expects: comma, space,
// semicolon or a new line all end an address.
function split(text) {
    return String(text || "")
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}

const looksLikeEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

// The same sentence the server sends back, said here before the round trip so
// a typo is caught while the person is still looking at the box.
function domainRefusal(email, domains) {
    if (!domains.length) return "";
    const at = String(email).split("@")[1] || "";
    if (domains.some((d) => d.toLowerCase() === at.toLowerCase())) return "";
    const allowed = domains.map((d) => `@${d}`).join(" or ");
    return `${email} can't be invited. Only ${allowed} addresses can join this workspace.`;
}

export default function InvitePeople({ teamId, onClose }) {
    // Escape closes it, as it does every other dialog in dChat.
    useEscapeToClose(onClose);

    const [state, setState] = useState(null);
    const [loading, setLoading] = useState(true);
    const [typed, setTyped] = useState("");
    const [chips, setChips] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const r = await api.get(`/api/v1/team-invites/${teamId}`);
            setState(r);
            setError("");
        } catch (e) {
            setError(e.message || "Could not load your invites.");
        } finally {
            setLoading(false);
        }
    }, [teamId]);

    useEffect(() => { load(); }, [load]);

    // An admin invited, revoked or blocked somebody while this dialog sat
    // open. Re-read rather than patch: whether an address may be invited
    // is the server's answer, and a dialog offering to invite somebody who
    // has just been blocked is a refusal waiting to happen.
    useEffect(() => onSetupChanged("invites", load), [load]);

    const domains = useMemo(() => (state && state.domains) || [], [state]);

    function addTyped(text) {
        const found = split(text);
        if (!found.length) return;
        setChips((was) => {
            const seen = new Set(was.map((c) => c.toLowerCase()));
            const next = [...was];
            for (const one of found) {
                if (!seen.has(one.toLowerCase())) { next.push(one); seen.add(one.toLowerCase()); }
            }
            return next.slice(0, 10);
        });
        setTyped("");
    }

    function onKey(e) {
        if (e.key === "Enter" || e.key === "," || e.key === " " || e.key === ";") {
            e.preventDefault();
            addTyped(typed);
        } else if (e.key === "Backspace" && !typed && chips.length) {
            setChips((was) => was.slice(0, -1));
        }
    }

    // Everything in the box, chips plus whatever is still being typed.
    const all = useMemo(() => {
        const seen = new Set(chips.map((c) => c.toLowerCase()));
        const rest = split(typed).filter((s) => !seen.has(s.toLowerCase()));
        return [...chips, ...rest];
    }, [chips, typed]);

    // The first thing wrong, said in full. One sentence is easier to act on
    // than five, and fixing it shows the next.
    const refusal = useMemo(() => {
        for (const one of all) {
            if (!looksLikeEmail(one)) return `${one} is not an email address.`;
            const no = domainRefusal(one, domains);
            if (no) return no;
        }
        return "";
    }, [all, domains]);

    const missing = !all.length
        ? "Enter at least one work email"
        : (refusal ? "Fix the address above" : "");

    async function send() {
        if (missing) return;
        setBusy(true);
        setError("");
        try {
            const r = await api.post(`/api/v1/team-invites/${teamId}`, { emails: all });
            setDone(r);
            setChips([]);
            setTyped("");
            await load();
        } catch (e) {
            setError(e.message || "Could not send that invite.");
        } finally {
            setBusy(false);
        }
    }

    async function act(inviteId, what) {
        setBusy(true);
        setError("");
        try {
            await api.post(`/api/v1/team-invites/${teamId}/${inviteId}/${what}`);
            await load();
        } catch (e) {
            setError(e.message || "That did not work. Try again shortly.");
        } finally {
            setBusy(false);
        }
    }

    const allowed = domains.map((d) => `@${d}`).join(" or ");
    const live = state && state.team_live !== false;

    return (
        <div className="dz-modal-back" role="presentation" onMouseDown={onClose}>
            <div
                className="dz-modal dz-invite"
                role="dialog"
                aria-modal="true"
                aria-label="Invite people"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-modal-head">
                    <h2>Invite people</h2>
                    <button type="button" className="dz-icon-button" onClick={onClose} title="Close">
                        <FiX aria-hidden="true" />
                        <span className="dz-visually-hidden">Close</span>
                    </button>
                </div>

                <div className="dz-modal-body">
                    {loading && <p className="dz-hint">Loading.</p>}

                    {!loading && state && !state.may_invite && (
                        <p className="dz-hint">
                            You cannot invite people into this workspace. Ask your Dolluz contact
                            to turn it on for you.
                        </p>
                    )}

                    {!loading && state && state.may_invite && (
                        <>
                            <p className="dz-hint">They will join {state.label} only.</p>

                            {!live && (
                                <p className="dz-error" role="alert">
                                    This workspace is archived, so nobody can be invited to it.
                                </p>
                            )}

                            <div className="dz-field">
                                <span className="dz-field-label">
                                    Work emails{allowed ? ` (${allowed} only)` : ""}
                                </span>
                                <div className="dz-invite-box">
                                    {chips.map((one) => (
                                        <span
                                            key={one}
                                            className={`dz-invite-chip${domainRefusal(one, domains) || !looksLikeEmail(one) ? " is-bad" : ""}`}
                                        >
                                            {one}
                                            <button
                                                type="button"
                                                className="dz-invite-chip-x"
                                                onClick={() => setChips((was) => was.filter((c) => c !== one))}
                                                title={`Take ${one} out`}
                                            >
                                                <FiX aria-hidden="true" />
                                                <span className="dz-visually-hidden">Take {one} out</span>
                                            </button>
                                        </span>
                                    ))}
                                    <input
                                        className="dz-invite-input"
                                        type="text"
                                        value={typed}
                                        placeholder={chips.length ? "" : "name@company.com"}
                                        aria-label="Work email"
                                        onChange={(e) => setTyped(e.target.value)}
                                        onKeyDown={onKey}
                                        onBlur={() => addTyped(typed)}
                                        disabled={busy || !live}
                                    />
                                </div>
                            </div>

                            {refusal && <p className="dz-error" role="alert">{refusal}</p>}

                            <p className="dz-hint dz-invite-note">
                                Sent as you via dChat. Replies go to {state.reply_to}.
                                The link works for {state.hours} hours. They sign in with their
                                email and a one-time code. Dolluz admins are notified of every invite.
                            </p>

                            {done && (
                                <div className="dz-invite-done" role="status">
                                    {done.sent && done.sent.length > 0 && (
                                        <p className="dz-hint">
                                            {done.sent.length === 1
                                                ? `Invite sent to ${done.sent[0].email}.`
                                                : `${done.sent.length} invites sent.`}
                                        </p>
                                    )}
                                    {done.refused && done.refused.map((one) => (
                                        <p className="dz-error" key={one.email}>{one.why}</p>
                                    ))}
                                </div>
                            )}

                            <h3 className="dz-invite-sub">Your invites</h3>
                            {!state.invites.length && (
                                <p className="dz-hint">You have not invited anybody yet.</p>
                            )}
                            <ul className="dz-invite-list">
                                {state.invites.map((one) => (
                                    <li key={one.invite_id}>
                                        <span className="dz-invite-who">
                                            <span className="dz-person-name">{one.email}</span>
                                            <span className="dz-invite-when">{whenLine(one)}</span>
                                        </span>
                                        <span className="dz-invite-acts">
                                            {one.status === "sent" && (
                                                <>
                                                    <button type="button" className="dz-button dz-button--quiet"
                                                        disabled={busy}
                                                        onClick={() => act(one.invite_id, "resend")}>
                                                        Resend
                                                    </button>
                                                    <button type="button" className="dz-button dz-button--quiet"
                                                        disabled={busy}
                                                        onClick={() => act(one.invite_id, "cancel")}>
                                                        Cancel
                                                    </button>
                                                </>
                                            )}
                                            {one.status === "expired" && (
                                                <button type="button" className="dz-button dz-button--quiet"
                                                    disabled={busy}
                                                    onClick={() => act(one.invite_id, "resend")}>
                                                    Resend
                                                </button>
                                            )}
                                            {one.status === "joined" && <span className="dz-side-tag">Joined</span>}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {error && <p className="dz-error" role="alert">{error}</p>}
                </div>

                <div className="dz-modal-foot">
                    <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                        Cancel
                    </button>
                    {state && state.may_invite && (
                        <button
                            type="button"
                            className="dz-button"
                            onClick={send}
                            disabled={Boolean(missing) || busy || !live}
                            title={missing || (live ? "Send the invites" : "This workspace is archived")}
                        >
                            <FiMail aria-hidden="true" />
                            {busy
                                ? "Sending"
                                : missing || `Send ${all.length === 1 ? "1 invite" : `${all.length} invites`}`}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

// "Sent yesterday - expires in 41 h", "Joined 14 Dec", in sir's own shape.
function whenLine(one) {
    if (one.status === "joined") {
        return one.joined_time ? `Joined ${shortDay(one.joined_time)}` : "Joined";
    }
    if (one.status === "blocked") return "Blocked by a Dolluz admin";
    if (one.status === "cancelled") return "Cancelled";
    if (one.status === "expired") return "The link has expired";
    const sent = one.created_time ? `Sent ${shortDay(one.created_time)}` : "Sent";
    return one.hours_left ? `${sent} - expires in ${one.hours_left} h` : sent;
}

function shortDay(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
