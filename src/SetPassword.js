// Step 3 of client sign-in: the password they set after their first code.
//
// Shared by the sign-in card and the invite screen, because it is the same
// moment reached by two doors and two copies would drift. The setup token is
// held in memory by whichever screen obtained it and handed in here; it is
// never stored, because it is a short-lived credential and a closed tab
// should not leave one behind.
//
// ONE RULE, AND IT IS A LENGTH. No upper case, no digit, no symbol.
// Composition rules push people towards Password1! and a passphrase that
// would take a century to guess fails most of them. The server enforces the
// same single rule, and this screen says what it is before anybody types.

import React, { useRef, useState } from "react";
import { FiEye, FiEyeOff } from "react-icons/fi";
import { api } from "./api";
import useAutofillSync from "./utils/useAutofillSync";
// Both doors into this screen already load it, but the :-webkit-autofill
// keyframe that tells us a password manager filled a box lives in there, so
// this card names it rather than relying on whoever rendered it. Webpack
// loads a stylesheet once however many files ask for it.
import "./SignIn.css";

export default function SetPassword({ setupToken, firstName, minLength = 10, onDone }) {
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [show, setShow] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const passwordRef = useRef(null);
    const confirmRef = useRef(null);

    // A password manager offering a new password writes into both boxes
    // without firing onChange. Without this the button would sit grey over
    // two filled fields. Same hook as the sign-in card.
    const autofill = useAutofillSync([
        { name: "password", ref: passwordRef, value: password, set: setPassword },
        { name: "confirm", ref: confirmRef, value: confirm, set: setConfirm },
    ]);

    const live = (ref, fallback) => {
        const el = ref.current;
        return typeof (el && el.value) === "string" && el.value ? el.value : fallback;
    };

    // Chrome will not say what it put in a box until the page is touched,
    // so these two say "the browser filled this" rather than "this holds
    // eleven characters". The real strings are read in submit, where the
    // click has already unsealed them, and checked properly there.
    const passwordSealed = !password && Boolean(autofill.filled.password);
    const confirmSealed = !confirm && Boolean(autofill.filled.confirm);

    const short = password.length > 0 && password.length < minLength;
    const mismatch = confirm.length > 0 && confirm !== password;

    // What is missing, under a button that is grey until nothing is. A
    // disabled button that does not say why is a dead end; this is the
    // why, in the same place and the same grey as every other card.
    const missing = (!password && !passwordSealed)
        ? `Enter a password of at least ${minLength} characters`
        : short
            ? `${minLength - password.length} more character${minLength - password.length === 1 ? "" : "s"} needed`
            : (!confirm && !confirmSealed)
                ? "Type it a second time to confirm"
                // Two sealed boxes cannot be compared, so they are not
                // called a mismatch. A manager that filled both filled them
                // with the same thing, and submit checks it for real.
                : (mismatch && !passwordSealed && !confirmSealed)
                    ? "The two do not match yet"
                    : "";

    async function submit(e) {
        e.preventDefault();
        if (busy) return;

        // The click unseals an autofilled box, so read both for real and
        // drop the browser's word for them.
        const typedPassword = live(passwordRef, password);
        const typedConfirm = live(confirmRef, confirm);
        if (typedPassword !== password) setPassword(typedPassword);
        if (typedConfirm !== confirm) setConfirm(typedConfirm);
        autofill.clear();

        // Guards, not messages: the button is grey until both are right,
        // and the grey line under it already says which one is not. The
        // flags are gone by now, so that line is telling the truth again.
        if (typedPassword.length < minLength) {
            if (passwordRef.current) passwordRef.current.focus();
            return;
        }
        if (typedConfirm !== typedPassword) {
            if (confirmRef.current) confirmRef.current.focus();
            return;
        }

        setBusy(true);
        setError("");
        try {
            await api.post("/api/v1/client/password/set", { setupToken, password: typedPassword });
            await onDone();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <form onSubmit={submit} noValidate>
            <h2 className="dz-signin-heading">Set your password</h2>
            <p className="dz-signin-sub">
                {firstName ? `Welcome, ${firstName}. ` : ""}
                This is the last step. After this you can sign in with your password
                or ask for a code, whichever you prefer.
            </p>

            <label className="dz-label" htmlFor="dz-newpass">New password</label>
            <div className="dz-input-wrap">
                <input
                    id="dz-newpass"
                    ref={passwordRef}
                    className="dz-input dz-input--withbutton"
                    type={show ? "text" : "password"}
                    autoComplete="new-password"
                    autoFocus
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                />
                <button
                    type="button"
                    className="dz-input-button"
                    onClick={() => setShow((v) => !v)}
                    aria-label={show ? "Hide password" : "Show password"}
                >
                    {show ? <FiEyeOff /> : <FiEye />}
                </button>
            </div>
            <p className="dz-signin-whynot">
                At least {minLength} characters. Anything you will remember: a short
                phrase beats a short word.
            </p>

            <label className="dz-label" htmlFor="dz-newpass2">Type it again</label>
            <input
                id="dz-newpass2"
                ref={confirmRef}
                className="dz-input"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
            />

            {error && <p className="dz-signin-error" role="alert">{error}</p>}

            <button
                type="submit"
                className="dz-button"
                disabled={busy || Boolean(missing)}
                title={missing || undefined}
            >
                {busy ? "Saving..." : "Save and open dChat"}
            </button>

            {missing && !busy && (
                <p className="dz-signin-missing" role="status">{missing}</p>
            )}
        </form>
    );
}
