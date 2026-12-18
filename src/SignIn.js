// The sign-in screen, built to F1 page 1.
//
// Two steps on one card. The password step never signs anybody in by itself:
// it comes back with a challenge, and the emailed code step is what actually
// starts a session. The card swaps its contents rather than navigating, so a
// person who mistypes the code can go back without losing their place.
//
// THE ONE-TIME CODE TAB IS DRAWN AND DISABLED, and that is a deliberate,
// flagged difference from the frozen screen. Two-factor is switched on for
// dChat, so the password door asks for two things: something known and
// something delivered to the work address. A code-only door asks for one,
// and a low wall beside a high one sets the height of both. The server has
// the switch (staff_code_only_signin) and it defaults to off, so turning the
// tab on is a setting rather than a rebuild. Disabled here means no request
// is made at all, which also means the tab cannot be used to find out which
// addresses have accounts.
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
import "./SignIn.css";

const RESEND_SECONDS = 30;

export default function SignIn() {
    const { refresh, notice } = useSession();

    // "password" or "code". The challenge is held in memory only, never in
    // storage: it is a short-lived credential and a tab that is closed
    // should not leave one behind.
    const [step, setStep] = useState("password");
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
    useAutofillSync([
        { ref: emailRef, value: email, set: setEmail },
        { ref: passwordRef, value: password, set: setPassword },
        { ref: codeRef, value: code, set: (v) => setCode(String(v).replace(/\D/g, "").slice(0, 6)) },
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

    // ── THE SIGN IN BUTTON IS NEVER DISABLED BY WHAT IS IN THE FIELDS ────
    //
    // It used to be, and the hook above was supposed to keep React's idea of
    // the fields level with what the browser had filled in. In real Chrome,
    // with a real saved password, it still lost the race often enough to
    // matter: the field held an email, the button was grey, and the only way
    // out was to retype something that already looked right. A disabled
    // button is the worst possible place for that bug, because there is
    // nothing to press to find out what is wrong.
    //
    // So the button is enabled whenever the form is not already working, and
    // the values are read OFF THE INPUTS at the moment it is pressed, which
    // is the one moment the DOM is certainly right. The state is still there
    // and still synced; it is no longer the thing that decides. Validation
    // happens on the press and says what is missing, in the same words the
    // hint used to.
    //
    // CLAUDE.md asks that a disabled button say what is missing. This button
    // answers that by not being disabled.
    // What is in a field RIGHT NOW: the DOM first, because an autofill writes
    // there and may not have reached React yet, and the state as the fallback
    // for a field that is not currently rendered.
    const liveValue = (ref, fallback) => {
        const el = ref && ref.current;
        return typeof (el && el.value) === "string" ? el.value : fallback;
    };

    async function submitPassword(e) {
        e.preventDefault();
        if (busy) return;

        const typedEmail = liveValue(emailRef, email).trim();
        const typedPassword = liveValue(passwordRef, password);

        // Put the state back in step with the fields, so what is on screen
        // and what the component believes cannot disagree after this point.
        if (typedEmail !== email) setEmail(typedEmail);
        if (typedPassword !== password) setPassword(typedPassword);

        if (!typedEmail) {
            setError("Enter your work email.");
            if (emailRef.current) emailRef.current.focus();
            return;
        }
        if (!/.+@.+\..+/.test(typedEmail)) {
            setError("That does not look like an email address.");
            if (emailRef.current) emailRef.current.focus();
            return;
        }
        if (!typedPassword) {
            setError("Enter your password.");
            if (passwordRef.current) passwordRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        setSaid("");
        try {
            const answer = await api.post("/api/v1/login/password", {
                email: typedEmail,
                password: typedPassword,
                remember,
            });
            if (answer.stage === "signed-in") {
                await refresh();
                return;
            }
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

    async function submitCode(e) {
        e.preventDefault();
        if (busy) return;

        // Same rule for the code: a browser that reads a one time code out of
        // the mailbox fills it the same silent way.
        const typedCode = liveValue(codeRef, code).replace(/\D/g, "").slice(0, 6);
        if (typedCode !== code) setCode(typedCode);

        if (!/^\d{6}$/.test(typedCode)) {
            setError("Enter the six digit code from your email.");
            if (codeRef.current) codeRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        try {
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
        setBusy(true);
        setError("");
        try {
            const answer = await api.post("/api/v1/login/code/resend", { challenge });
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
        setCode("");
        setError("");
        setSaid("");
        setTrustDevice(false);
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
                    {step === "password" ? (
                        <form onSubmit={submitPassword} noValidate>
                            <h2 className="dz-signin-heading">Sign in</h2>
                            <p className="dz-signin-sub">
                                Use your company email. Same sign-in as other Dolluz apps.
                            </p>

                            <div className="dz-segmented" role="group" aria-label="How to sign in">
                                <button
                                    type="button"
                                    className="dz-segment is-active"
                                    aria-pressed="true"
                                >
                                    Password
                                </button>
                                <button
                                    type="button"
                                    className="dz-segment"
                                    disabled
                                    aria-pressed="false"
                                    aria-describedby="dz-otp-why"
                                >
                                    One-time code (OTP)
                                </button>
                            </div>
                            <p id="dz-otp-why" className="dz-signin-whynot">
                                A code on its own is switched off for Dolluz staff. Sign in
                                with your password and we will email you a code after.
                            </p>

                            <label className="dz-label" htmlFor="dz-email">Work email</label>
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
                                <a
                                    className="dz-link"
                                    href="https://inside.dolluzcorp.com/login"
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    Forgot password?
                                </a>
                            </div>

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button type="submit" className="dz-button" disabled={busy}>
                                {busy ? "Checking..." : "Sign in"}
                            </button>

                            <p className="dz-signin-note">
                                New here? Use the invite link from your email. It expires in 72
                                hours. No invite? Ask your Dolluz contact.
                            </p>
                        </form>
                    ) : (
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
                                        This applies to any browser you sign in from, not just this one.
                                    </span>
                                </label>
                            )}

                            {error && <p className="dz-signin-error" role="alert">{error}</p>}

                            <button type="submit" className="dz-button" disabled={busy}>
                                {busy ? "Checking..." : "Sign in"}
                            </button>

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
                </div>

                {/* Announced to screen readers without taking space on screen. */}
                <p className="dz-visually-hidden" role="status">{said}</p>
            </section>
        </div>
    );
}
