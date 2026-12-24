// The Join dChat screen, built to F1 page 12 and page 1.
//
// This is the ONE page in dChat that is reachable with no session at all,
// because somebody following an invite link has not got one yet. It is
// mounted above the session gate in App.js for that reason, and it is the
// only thing mounted there.
//
// FOUR STATES, and they are genuinely different. Checking, a live invite, a
// dead one, and the code step. "Dead" is split further by the server into
// expired, already used and no longer valid, because the person holding the
// link was sent it and telling them which of the three happened is the
// difference between asking for a new link and clicking the same one again.
//
// The address is shown MASKED and cannot be changed. The code goes to the
// invited address whatever anybody types, so there is no field to type in:
// an invite link plus a typed address would be a way to send codes to
// somewhere the invite was never for.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiArrowLeft } from "react-icons/fi";
import { api } from "./api";
import { useSession } from "./session";
import SetPassword from "./SetPassword";
import useAutofillSync from "./utils/useAutofillSync";
import "./SignIn.css";

const RESEND_SECONDS = 30;

// The token arrives as a prop rather than from useParams, because this
// component is rendered ABOVE the <Routes> tree by the gate in App.js and so
// has no route params of its own.
export default function ClientInvite({ token }) {
    const { refresh } = useSession();

    // "checking" | "ok" | "dead" | "code" | "set_password"
    const [state, setState] = useState("checking");
    const [invite, setInvite] = useState(null);
    const [deadMessage, setDeadMessage] = useState("");

    const [challenge, setChallenge] = useState(null);
    const [sentTo, setSentTo] = useState("");
    const [expiresInMinutes, setExpiresIn] = useState(10);
    const [setup, setSetup] = useState(null);

    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [said, setSaid] = useState("");
    const [resendIn, setResendIn] = useState(0);

    const codeRef = useRef(null);

    // A phone or a password manager can drop the six digits in without an
    // onChange, so the button would sit grey over a filled box. Chrome also
    // refuses to say WHAT it dropped in there until the page is touched,
    // which is why the hook reports that a field was filled rather than
    // only trying to read it. The real digits are read at submit.
    const autofill = useAutofillSync([
        {
            name: "code",
            ref: codeRef,
            value: code,
            set: (v) => setCode(String(v).replace(/\D/g, "").slice(0, 6)),
        },
    ]);

    const liveCode = () => {
        const el = codeRef.current;
        const raw = typeof (el && el.value) === "string" ? el.value : code;
        return String(raw).replace(/\D/g, "").slice(0, 6);
    };

    // What the Continue button is waiting for. Grey until the six digits
    // are there, with the reason underneath, same as every other card.
    const codeMissing = (code.length === 6 || autofill.filled.code)
        ? ""
        : !code
            ? "Type the six digit code from your email"
            : `${6 - code.length} more digit${6 - code.length === 1 ? "" : "s"}`;

    useEffect(() => {
        let gone = false;
        (async () => {
            try {
                const answer = await api.get(`/api/v1/client/invite/${encodeURIComponent(token)}`);
                if (gone) return;
                if (answer.state === "ok") {
                    setInvite(answer);
                    setState("ok");
                } else {
                    setDeadMessage(answer.message || "This invite link is no longer valid.");
                    setState("dead");
                }
            } catch (err) {
                if (gone) return;
                setDeadMessage(err.message);
                setState("dead");
            }
        })();
        return () => { gone = true; };
    }, [token]);

    useEffect(() => {
        if (resendIn <= 0) return undefined;
        const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
        return () => clearTimeout(t);
    }, [resendIn]);

    useEffect(() => {
        if (state === "code" && codeRef.current) codeRef.current.focus();
    }, [state]);

    const ask = useCallback(async () => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            const answer = await api.post(`/api/v1/client/invite/${encodeURIComponent(token)}/code`, {});
            setChallenge(answer.challenge);
            setSentTo(answer.sentTo || invite?.email || "your email address");
            setExpiresIn(answer.expiresInMinutes || 10);
            setResendIn(RESEND_SECONDS);
            setCode("");
            setState("code");
            setSaid(`We sent a code to ${answer.sentTo}.`);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }, [busy, token, invite]);

    async function submitCode(e) {
        e.preventDefault();
        if (busy) return;

        // The click is the gesture that lets us read an autofilled box, so
        // read it now and stop taking the browser's word for it.
        const typedCode = liveCode();
        if (typedCode !== code) setCode(typedCode);
        autofill.clear();

        // A guard, not a message: the button is grey until the six digits
        // are there and the grey line under it already says so.
        if (!/^\d{6}$/.test(typedCode)) {
            if (codeRef.current) codeRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        try {
            const answer = await api.post("/api/v1/client/code/verify", { challenge, code: typedCode });
            if (answer.stage === "set_password") {
                setSetup(answer);
                setState("set_password");
                return;
            }
            await refresh();
        } catch (err) {
            setError(err.message);
            setCode("");
            if (codeRef.current) codeRef.current.focus();
        } finally {
            setBusy(false);
        }
    }

    async function resend() {
        if (resendIn > 0 || busy) return;
        setBusy(true);
        setError("");
        try {
            const answer = await api.post("/api/v1/client/code/resend", { challenge });
            setSentTo(answer.sentTo || sentTo);
            setResendIn(RESEND_SECONDS);
            setSaid(`We sent another code to ${answer.sentTo || sentTo}.`);
        } catch (err) {
            setError(err.message);
            if (err.body && err.body.retryAfterSeconds) setResendIn(err.body.retryAfterSeconds);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="dz-signin">
            <section className="dz-signin-brand">
                <div className="dz-signin-wordmark">
                    Dolluz Corp<span className="dz-signin-dot">.</span>
                </div>

                <div className="dz-signin-pitch">
                    <h1 className="dz-signin-title">
                        dChat<span className="dz-signin-dot">.</span>
                    </h1>
                    <p className="dz-signin-lede">
                        Chat with your team and the Dolluz Corp people who work with
                        you, privately, in one place.
                    </p>
                </div>

                <ul className="dz-signin-facts">
                    <li>Invite-only. You see only your own workspace.</li>
                    <li>You see only the people working with you.</li>
                    <li>Every message and file stays inside dChat.</li>
                </ul>
            </section>

            <section className="dz-signin-panel">
                <div className="dz-signin-card">
                    {state === "checking" && (
                        <div role="status">
                            <h2 className="dz-signin-heading">Checking your invite</h2>
                            <p className="dz-signin-sub">One moment.</p>
                        </div>
                    )}

                    {state === "dead" && (
                        <div>
                            <h2 className="dz-signin-heading">This link will not open</h2>
                            <p className="dz-signin-sub">{deadMessage}</p>
                            <a className="dz-button dz-button--link" href="/">Go to the sign-in page</a>
                            <p className="dz-signin-note">
                                Already have a dChat account? Sign in with your email instead.
                            </p>
                        </div>
                    )}

                    {state === "ok" && (
                        <div>
                            <h2 className="dz-signin-heading">Join dChat</h2>
                            <p className="dz-signin-sub">
                                You have been invited to the <strong>{invite.clientName}</strong>{" "}
                                workspace. We will email a six digit code to{" "}
                                <strong>{invite.email}</strong> to confirm it is you.
                            </p>

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button type="button" className="dz-button" onClick={ask} disabled={busy}>
                                {busy ? "Sending..." : "Email me a code"}
                            </button>

                            <p className="dz-signin-note">
                                The code goes to the address this invite was sent to, so
                                there is nothing to type here. It expires in a few minutes
                                and you can ask for another.
                            </p>
                        </div>
                    )}

                    {state === "code" && (
                        <form onSubmit={submitCode} noValidate>
                            <button type="button" className="dz-back" onClick={() => { setState("ok"); setError(""); }}>
                                <FiArrowLeft aria-hidden="true" />
                                <span>Back</span>
                            </button>

                            <h2 className="dz-signin-heading">Check your email</h2>
                            <p className="dz-signin-sub">
                                We sent a six digit code to <strong>{sentTo}</strong>. It expires
                                in {expiresInMinutes} minutes.
                            </p>

                            <label className="dz-label" htmlFor="dz-invite-code">Sign-in code</label>
                            <input
                                id="dz-invite-code"
                                ref={codeRef}
                                className="dz-input dz-input--code"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={6}
                                value={code}
                                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                            />

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button
                                type="submit"
                                className="dz-button"
                                disabled={busy || Boolean(codeMissing)}
                                title={codeMissing || undefined}
                            >
                                {busy ? "Checking..." : "Continue"}
                            </button>

                            {codeMissing && !busy && (
                                <p className="dz-signin-missing" role="status">{codeMissing}</p>
                            )}

                            <div className="dz-signin-resend">
                                {resendIn > 0 ? (
                                    <span className="dz-signin-muted">
                                        You can ask for another code in {resendIn} seconds.
                                    </span>
                                ) : (
                                    <button type="button" className="dz-link dz-link--button" onClick={resend}>
                                        Send another code
                                    </button>
                                )}
                            </div>
                        </form>
                    )}

                    {state === "set_password" && (
                        <SetPassword
                            setupToken={setup.setupToken}
                            firstName={setup.firstName}
                            minLength={setup.minLength}
                            onDone={refresh}
                        />
                    )}
                </div>

                <p className="dz-visually-hidden" role="status">{said}</p>
            </section>
        </div>
    );
}
