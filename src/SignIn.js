// The sign-in screen, built to F1 page 1.
//
// Two steps on one card. The password step never signs anybody in by itself:
// it comes back with a challenge, and the emailed code step is what actually
// starts a session. The card swaps its contents rather than navigating, so a
// person who mistypes the code can go back without losing their place.
//
// BOTH TABS SERVE BOTH SIDES. The one-time code tab used to be the client
// door alone, shut to staff by a setting that defaulted to off. Sir's F1
// page 1 does not draw it that way and Pavithran decided on 28 December
// that an employee uses it like anybody else: type the address, read the
// code out of the mailbox, and that is the sign-in. No password and no
// second code. A client user still needs it most, because until they have
// set a password a code is the only thing they can have.
//
// EACH TAB TRIES STAFF FIRST AND CLIENTS SECOND.
// Both answer with the same single failure sentence, so the second request
// reveals nothing the first did not, and it is only made when the first has
// already refused.
//
// Nothing on this screen ever tells you WHY a sign-in failed. No such
// address, deleted, deactivated, dChat switched off and wrong password all
// produce one message, which names the possibilities out loud so that being
// shown it reveals nothing.

import React, { useEffect, useRef, useState } from "react";
import { FiEye, FiEyeOff, FiArrowLeft } from "react-icons/fi";
import { api } from "./api";
import { useSession } from "./session";
import useAutofillSync from "./utils/useAutofillSync";
import SetPassword from "./SetPassword";
import dolluzLockup from "./assets/img/dolluz-lockup-reversed.png";
import "./SignIn.css";

const RESEND_SECONDS = 30;

export default function SignIn() {
    const { refresh, notice } = useSession();

    // "password" or "code". The challenge is held in memory only, never in
    // storage: it is a short-lived credential and a tab that is closed
    // should not leave one behind.
    const [step, setStep] = useState("password");
    // Which door the code step belongs to, so verify and resend go back to
    // the server that issued the challenge. The two flows are deliberately
    // separate routes with separate secrets, and a challenge from one is not
    // a challenge the other will read.
    const [codeVia, setCodeVia] = useState("staff");
    // Which of the two doors on the first card is showing: "password" or
    // "code". Only the card changes; nothing is decided here.
    const [tab, setTab] = useState("password");
    // What the client code step came back with when there is no password yet.
    const [setup, setSetup] = useState(null);
    const [challenge, setChallenge] = useState(null);
    const [sentTo, setSentTo] = useState("");
    const [expiresInMinutes, setExpiresIn] = useState(5);
    const [trustDays, setTrustDays] = useState(0);

    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [remember, setRemember] = useState(true);

    const [code, setCode] = useState("");
    const [trustDevice, setTrustDevice] = useState(false);

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [said, setSaid] = useState("");
    const [resendIn, setResendIn] = useState(0);

    const codeRef = useRef(null);
    const emailRef = useRef(null);
    const passwordRef = useRef(null);

    // Chrome fills a saved email and password straight into the DOM without
    // firing onChange, so React went on believing both fields were empty and
    // the Sign in button stayed disabled saying "Enter your work email" over
    // a field that visibly held one. The only way out was to retype something
    // that already looked right.
    //
    // It cannot be reproduced by clicking through the app, because it only
    // happens to people who have a saved password, which is most people. The
    // hook and its test are dSlip's, copied unchanged: the bug is the same in
    // every Dolluz sign-in screen and the fix should not drift between them.
    //
    // The code field is in the list too. A browser that can read a one time
    // code out of the mailbox fills it the same silent way.
    //
    // What comes back is which fields the browser filled, NOT what it put in
    // them. Chrome will not say what it put in them until the person touches
    // the page. That is enough: a field the browser filled counts as filled
    // for the button, and the real values are read in submit, below, where
    // the click has already unsealed them.
    const autofill = useAutofillSync([
        { name: "email", ref: emailRef, value: email, set: setEmail },
        { name: "password", ref: passwordRef, value: password, set: setPassword },
        { name: "code", ref: codeRef, value: code, set: (v) => setCode(String(v).replace(/\D/g, "").slice(0, 6)) },
    ]);

    // A problem the session provider already knows about, such as being
    // signed out by an administrator, is shown once on arrival.
    useEffect(() => {
        if (notice) setError(notice);
    }, [notice]);

    useEffect(() => {
        if (step === "code" && codeRef.current) codeRef.current.focus();
    }, [step]);

    useEffect(() => {
        if (resendIn <= 0) return undefined;
        const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
        return () => clearTimeout(t);
    }, [resendIn]);

    // ── THE BUTTON IS GREY UNTIL THE FORM IS READY ───────────────────────
    //
    // The house pattern, the same as dSlip: nothing to press until there is
    // something to send, and a quiet grey line under the button saying what
    // is still missing. A red box belongs to a real failure - a wrong
    // password, a locked account, a server that would not answer - and
    // never to a form somebody has not filled in yet.
    //
    // THE AUTOFILL PROBLEM, which is the reason this was briefly given up
    // on: a browser filling a saved password writes into the DOM without
    // firing onChange, so React believes the fields are empty and the
    // button stays grey over a field that visibly holds an email.
    // useAutofillSync catches that three ways (a short settle, the
    // :-webkit-autofill animation, and the first pointerdown). The late
    // sweep below is the fourth: while the button is grey, the fields are
    // re-read a few times a second, so a fill that arrives after everything
    // else has given up still turns the button orange with nothing clicked.
    const liveValue = (ref, fallback) => {
        const el = ref && ref.current;
        return typeof (el && el.value) === "string" ? el.value : fallback;
    };

    const looksLikeEmail = (value) => /.+@.+\..+/.test(String(value || "").trim());

    // What is still missing, in the words that go under the button. Empty
    // means ready.
    // A field counts as filled when we can see a value in it OR when the
    // browser has told us it filled it and is not yet letting us look. The
    // second half is the whole point: without it the button is grey over a
    // form that is visibly complete.
    const emailFilled = Boolean(email.trim()) || Boolean(autofill.filled.email);
    const passwordFilled = Boolean(password) || Boolean(autofill.filled.password);
    const codeFilled = code.length === 6 || Boolean(autofill.filled.code);

    const missing = step === "code"
        ? (codeFilled
            ? ""
            : code.length === 0
                ? "Type the six digit code from your email"
                : `${6 - code.length} more digit${6 - code.length === 1 ? "" : "s"}`)
        : !emailFilled
            ? (tab === "code" ? "Enter your email" : "Enter your work email")
            // Only judge the shape of an address we can actually read. A
            // sealed autofilled one gets the benefit of the doubt here and
            // is checked properly at submit, a moment later.
            : (email.trim() && !looksLikeEmail(email))
                ? "That does not look like an email address"
                : (tab === "password" && !passwordFilled)
                    ? "Enter your password"
                    : "";

    const ready = !missing;

    // The late sweep, the fifth net. Only while something is still missing,
    // and it stops the moment the form is ready, so it costs nothing once
    // somebody is typing. It asks the hook to look again rather than reading
    // values itself: reading values is the thing Chrome refuses to answer,
    // and asking it on a timer would be refused on a timer.
    const recheck = autofill.recheck;
    useEffect(() => {
        if (ready || busy) return undefined;
        const timer = setInterval(recheck, 300);
        return () => clearInterval(timer);
    }, [ready, busy, recheck]);

    async function submitPassword(e) {
        e.preventDefault();
        if (busy) return;

        const typedEmail = liveValue(emailRef, email).trim();
        const typedPassword = liveValue(passwordRef, password);

        // Put the state back in step with the fields, so what is on screen
        // and what the component believes cannot disagree after this point.
        if (typedEmail !== email) setEmail(typedEmail);
        if (typedPassword !== password) setPassword(typedPassword);

        // THE CLICK IS THE GESTURE. Until it happened, Chrome would not say
        // what it had put in these fields and the button was trusting its
        // word that it had put something. Now the values can be read, they
        // are the only truth worth having, so the browser's word is dropped
        // and the checks below run on what is actually there.
        autofill.clear();

        // A guard, not a message. The grey line under the button already
        // says what is missing; a red box would be shouting about a form
        // nobody has finished filling in. Dropping the flags a moment ago
        // is what puts that line back, so a sealed field that turns out to
        // be empty explains itself instead of doing nothing.
        if (!typedEmail || !looksLikeEmail(typedEmail)) {
            if (emailRef.current) emailRef.current.focus();
            return;
        }
        if (!typedPassword) {
            if (passwordRef.current) passwordRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        setSaid("");
        try {
            let answer;
            try {
                answer = await api.post("/api/v1/login/password", {
                    email: typedEmail,
                    password: typedPassword,
                    remember,
                });
            } catch (staffErr) {
                // Not a Dolluz employee, or not the right password for one.
                // Try the client door with the same credentials. Only a
                // refusal falls through: a 429 or a 503 is the server saying
                // something about itself and is passed straight on, because
                // asking the other door would not change the answer and
                // would spend the other door's rate limit doing it.
                if (staffErr.status !== 401) throw staffErr;
                await api.post("/api/v1/client/password", {
                    email: typedEmail,
                    password: typedPassword,
                    remember,
                });
                await refresh();
                return;
            }

            if (answer.stage === "signed-in") {
                await refresh();
                return;
            }
            setCodeVia("staff");
            setChallenge(answer.challenge);
            setSentTo(answer.sentTo || "your work address");
            setExpiresIn(answer.expiresInMinutes || 5);
            setTrustDays(answer.trustDays || 0);
            setPassword("");
            setResendIn(RESEND_SECONDS);
            setStep("code");
            setSaid(`We sent a code to ${answer.sentTo}.`);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    // The one-time code door, for Dolluz staff and clients alike. The staff
    // route is asked first and the client route second, which is the order
    // the password tab uses.
    //
    // A CHALLENGE IS WHAT SAYS A CODE WENT OUT. Both routes answer the same
    // quiet way to an address they do not know - a hundred and one, a
    // masked address, and no challenge in it - so that neither screen can be
    // used to find out who has an account. That is also the signal to try
    // the other door: no challenge means nobody was found there.
    //
    // The two requests spend one slot each on two separate rate limits, so
    // asking staff first takes nothing away from the client limit.
    async function submitCodeRequest(e) {
        e.preventDefault();
        if (busy) return;

        const typedEmail = liveValue(emailRef, email).trim();
        if (typedEmail !== email) setEmail(typedEmail);

        // The click unsealed the field, so stop taking the browser's word
        // for it and go by what is in there.
        autofill.clear();

        if (!typedEmail || !looksLikeEmail(typedEmail)) {
            if (emailRef.current) emailRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        setSaid("");
        try {
            let via = "staff";
            let answer = null;
            try {
                answer = await api.post("/api/v1/login/code/request", { email: typedEmail, remember });
            } catch (staffErr) {
                // A refusal falls through to the client door. A rate limit
                // or a broken server is the server talking about itself:
                // pass it straight on, because the other door would not
                // answer differently and would spend its own limit saying
                // so.
                if (staffErr.status === 429 || staffErr.status >= 500) throw staffErr;
            }

            if (!answer || !answer.challenge) {
                via = "client";
                answer = await api.post("/api/v1/client/code", { email: typedEmail, remember });
            }

            setCodeVia(via);
            setChallenge(answer.challenge || null);
            setSentTo(answer.sentTo || typedEmail);
            setExpiresIn(answer.expiresInMinutes || (via === "staff" ? 5 : 10));
            // No trust tick on this tab, for either side. Trusting a browser
            // skips the code, and the code is the whole of this door.
            setTrustDays(0);
            setResendIn(RESEND_SECONDS);
            setStep("code");
            setSaid(`We sent a code to ${answer.sentTo}.`);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    async function submitCode(e) {
        e.preventDefault();
        if (busy) return;

        // Same rule for the code: a browser that reads a one time code out of
        // the mailbox fills it the same silent way.
        const typedCode = liveValue(codeRef, code).replace(/\D/g, "").slice(0, 6);
        if (typedCode !== code) setCode(typedCode);

        autofill.clear();

        if (!/^\d{6}$/.test(typedCode)) {
            if (codeRef.current) codeRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        try {
            if (codeVia === "client") {
                // No challenge means no code was sent, because there was
                // nobody to send one to. The wording is the same one a wrong
                // code gets, so this screen still does not confirm whether
                // the address is known.
                if (!challenge) throw Object.assign(
                    new Error("That code is wrong or has expired. Ask for a new one."),
                    { status: 400 }
                );
                const answer = await api.post("/api/v1/client/code/verify", { challenge, code: typedCode });
                if (answer.stage === "set_password") {
                    setSetup(answer);
                    setStep("set_password");
                    return;
                }
                await refresh();
                return;
            }
            await api.post("/api/v1/login/code/verify", { challenge, code: typedCode, trustDevice });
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
        if (!challenge) {
            // Same reason as above: there is nothing to resend, and saying so
            // would confirm the address is not known.
            setResendIn(RESEND_SECONDS);
            setSaid("We sent another code if that address has a dChat account.");
            return;
        }
        setBusy(true);
        setError("");
        try {
            const answer = await api.post(
                codeVia === "client" ? "/api/v1/client/code/resend" : "/api/v1/login/code/resend",
                { challenge }
            );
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

    function startOver() {
        setStep("password");
        setChallenge(null);
        setCodeVia("staff");
        setSetup(null);
        setCode("");
        setError("");
        setSaid("");
        setTrustDevice(false);
    }

    return (
        <div className="dz-signin">
            <section className="dz-signin-brand">
                {/* THE REVERSED LOCKUP, the same image dAdmin's login
                    panel carries in the same corner, at the same 58px
                    height, so the two sign-in screens read as one suite.
                    Reversed means its lettering is white, which is why
                    this one works on navy and DOLLUZ_CORP.png would not.

                    It is one image, not an eagle beside live text: the
                    spacing between the eagle, "DOLLUZ CORP" and the
                    tagline is part of the artwork and must not be
                    rebuilt in CSS.

                    The big "dChat." below is untouched: that is the
                    frozen F1 screen and it stays. */}
                <div className="dz-signin-wordmark">
                    <img
                        className="dz-signin-lockup"
                        src={dolluzLockup}
                        alt="Dolluz Corp. One Place. One Start. One Team."
                        width="222"
                        height="58"
                    />
                </div>

                <div className="dz-signin-pitch">
                    <h1 className="dz-signin-title">
                        dChat<span className="dz-signin-dot">.</span>
                    </h1>
                    <p className="dz-signin-lede">
                        One place for you and your Dolluz team. Chat, share files and
                        raise escalations, privately.
                    </p>
                </div>

                <ul className="dz-signin-facts">
                    <li>Invite-only. Access is approved by your Dolluz admin.</li>
                    <li>You only see the people working with you.</li>
                    <li>Every message and file stays inside dChat.</li>
                </ul>
            </section>

            <section className="dz-signin-panel">
                <div className="dz-signin-card">
                    {step === "password" && (
                        <form onSubmit={tab === "code" ? submitCodeRequest : submitPassword} noValidate>
                            <h2 className="dz-signin-heading">Sign in</h2>
                            <p className="dz-signin-sub">
                                Use your company email. Same sign-in as other Dolluz apps.
                            </p>

                            <div className="dz-segmented" role="group" aria-label="How to sign in">
                                <button
                                    type="button"
                                    className={`dz-segment${tab === "password" ? " is-active" : ""}`}
                                    aria-pressed={tab === "password"}
                                    onClick={() => { setTab("password"); setError(""); }}
                                >
                                    Password
                                </button>
                                <button
                                    type="button"
                                    className={`dz-segment${tab === "code" ? " is-active" : ""}`}
                                    aria-pressed={tab === "code"}
                                    aria-describedby="dz-otp-why"
                                    onClick={() => { setTab("code"); setError(""); }}
                                >
                                    One-time code (OTP)
                                </button>
                            </div>
                            <p id="dz-otp-why" className="dz-signin-whynot">
                                {tab === "code"
                                    ? "Dolluz staff and clients. We email a code to your address and that code signs you in."
                                    : "Dolluz staff and clients who have set a password. We email a code after your password."}
                            </p>

                            <label className="dz-label" htmlFor="dz-email">
                                {tab === "code" ? "Your email" : "Work email"}
                            </label>
                            <input
                                id="dz-email"
                                ref={emailRef}
                                className="dz-input"
                                type="email"
                                autoComplete="username"
                                autoFocus
                                spellCheck="false"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@dolluzcorp.com"
                            />

                            {tab === "password" && (
                              <>
                            <label className="dz-label" htmlFor="dz-password">Password</label>
                            <div className="dz-input-wrap">
                                <input
                                    id="dz-password"
                                    ref={passwordRef}
                                    className="dz-input dz-input--withbutton"
                                    type={showPassword ? "text" : "password"}
                                    autoComplete="current-password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                />
                                <button
                                    type="button"
                                    className="dz-input-button"
                                    onClick={() => setShowPassword((v) => !v)}
                                    aria-label={showPassword ? "Hide password" : "Show password"}
                                >
                                    {showPassword ? <FiEyeOff /> : <FiEye />}
                                </button>
                            </div>
                              </>
                            )}

                            <div className="dz-signin-row">
                                <label className="dz-check">
                                    <input
                                        type="checkbox"
                                        checked={remember}
                                        onChange={(e) => setRemember(e.target.checked)}
                                    />
                                    <span>Keep me signed in</span>
                                </label>
                                {/* Out to the Dolluz portal, not a second
                                    reset of its own. dChat can read the
                                    password hash and cannot change it, which
                                    is deliberate: one shared password should
                                    have one place to reset it, and that place
                                    should not be the app that takes messages
                                    from outside the company. Hardcoded rather
                                    than read from the server, because this
                                    screen is shown to people who have no
                                    session to read anything with. */}
                                {tab === "password" ? (
                                    <a
                                        className="dz-link"
                                        href="https://inside.dolluzcorp.com/login"
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        Forgot password?
                                    </a>
                                ) : (
                                    // A client who has forgotten theirs is
                                    // already on the screen that solves it,
                                    // so this says so rather than sending
                                    // them to the staff portal, which has
                                    // nothing of theirs in it.
                                    <span className="dz-signin-muted">
                                        Forgotten it? The code signs you in.
                                    </span>
                                )}
                            </div>

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button
                                type="submit"
                                className="dz-button"
                                disabled={busy || !ready}
                                title={ready ? undefined : missing}
                            >
                                {busy
                                    ? (tab === "code" ? "Sending..." : "Checking...")
                                    : (tab === "code" ? "Email me a code" : "Sign in")}
                            </button>
                            {!ready && !busy && (
                                <p className="dz-signin-missing" role="status">{missing}</p>
                            )}

                            <p className="dz-signin-note">
                                New here? Use the invite link from your email. It expires in 72
                                hours. No invite? Ask your Dolluz contact.
                            </p>
                        </form>
                    )}

                    {step === "code" && (
                        <form onSubmit={submitCode} noValidate>
                            <button type="button" className="dz-back" onClick={startOver}>
                                <FiArrowLeft aria-hidden="true" />
                                <span>Use a different account</span>
                            </button>

                            <h2 className="dz-signin-heading">Check your email</h2>
                            <p className="dz-signin-sub">
                                We sent a six digit code to <strong>{sentTo}</strong>. It expires
                                in {expiresInMinutes} minutes.
                            </p>

                            <label className="dz-label" htmlFor="dz-code">Sign-in code</label>
                            <input
                                id="dz-code"
                                ref={codeRef}
                                className="dz-input dz-input--code"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={6}
                                value={code}
                                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                            />

                            {trustDays > 0 && (
                                <label className="dz-check dz-check--block">
                                    <input
                                        type="checkbox"
                                        checked={trustDevice}
                                        onChange={(e) => setTrustDevice(e.target.checked)}
                                    />
                                    <span>
                                        Do not ask for a code again for {trustDays} days.
                                        This browser only. Other browsers and devices still ask for a code.
                                    </span>
                                </label>
                            )}

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button
                                type="submit"
                                className="dz-button"
                                disabled={busy || !ready}
                                title={ready ? undefined : missing}
                            >
                                {busy ? "Checking..." : "Sign in"}
                            </button>
                            {!ready && !busy && (
                                <p className="dz-signin-missing" role="status">{missing}</p>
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

                    {step === "set_password" && setup && (
                        <SetPassword
                            setupToken={setup.setupToken}
                            firstName={setup.firstName}
                            minLength={setup.minLength}
                            onDone={refresh}
                        />
                    )}
                </div>

                {/* Announced to screen readers without taking space on screen. */}
                <p className="dz-visually-hidden" role="status">{said}</p>
            </section>
        </div>
    );
}
