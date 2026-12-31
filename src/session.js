// Who is signed in, for the whole app, from one place.
//
// This replaces the scaffolding that used to guess from the address bar.
// The answer now comes from the server, from GET /api/v1/login/me, and the
// server decides all of it: who you are, your role, which rail items you
// see and which app tiles exist. Nothing here is a permission. It decides
// what is drawn, never what is allowed, and every allowed-or-not decision is
// made again on the server on every request. Somebody who edits this in
// their browser changes their own menu and gains nothing.
//
// Three states, and they are genuinely different: loading, signed in, signed
// out. Collapsing loading into signed out would flash the sign-in screen at
// somebody who is already signed in, every time they open the app.

import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
} from "react";
import { api, setSessionEndedHandler } from "./api";
import { forgetEverything } from "./chat/autocorrect/myWords";
import { connectRealtime, disconnectRealtime } from "./realtime";
import useRefetchOnFocus from "./utils/useRefetchOnFocus";

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
    const [state, setState] = useState({ status: "loading", data: null, notice: "" });

    const load = useCallback(async () => {
        try {
            const data = await api.get("/api/v1/login/me");
            setState({ status: "in", data, notice: "" });
        } catch (e) {
            // A 401 is the ordinary answer for somebody who is not signed in.
            // Anything else is a real fault, and the sign-in screen says so
            // rather than pretending the password was wrong.
            setState({
                status: "out",
                data: null,
                notice: e.status && e.status !== 401 ? e.message : "",
            });
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    // The server can end a session at any moment: revoked, deactivated, or
    // dChat access switched off. CLAUDE.md requires that to bite within a
    // minute. When any call comes back 401, the whole app returns to the
    // sign-in screen at once, carrying the server's own wording so the
    // person is told what happened rather than just being logged out.
    useEffect(() => {
        setSessionEndedHandler((message) => {
            setState((prev) =>
                prev.status === "out" ? prev : { status: "out", data: null, notice: message || "" }
            );
        });
        return () => setSessionEndedHandler(null);
    }, []);

    // The socket, open for exactly as long as somebody is signed in.
    //
    // This is the half of the one minute cut-off the person actually sees. A
    // REST call is checked when it is made, so an idle tab could sit there
    // looking signed in long after the account was switched off. The server
    // sweeps its open connections every minute and says session:ended on the
    // way out; this turns that into the sign-in screen, with the reason.
    useEffect(() => {
        if (state.status !== "in") return undefined;

        connectRealtime({
            onEnded: (message) => {
                setState({ status: "out", data: null, notice: message || "" });
            },
            // An admin changed something in dAdmin that decides what this
            // person may see. Ask the server again rather than patching
            // anything here: load() is the same call sign-in makes, so a
            // rail redrawn this way and a rail drawn on a fresh sign-in
            // cannot end up different.
            onSettings: () => { load(); },
            // A team was renamed, archived, reopened or deleted. The
            // workspace names in the rail and the Team filter come from
            // here, so this screen is as stale as the chat list is.
            onTeamChanged: () => { load(); },
            // A tile was granted or taken away in Access Center. The Apps
            // rail item and the tiles themselves are part of this answer,
            // so the same call redraws both.
            onApps: () => { load(); },
        });

        return () => disconnectRealtime();
        // Only on the way in and the way out. Re-running on every change to
        // state would tear the connection down and rebuild it for a changed
        // notice, which is a reconnect storm waiting to happen.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.status]);

    // THE BACKUP, for an event that never arrived: a laptop that was
    // asleep, a socket that had dropped, a tab a phone put to sleep. See
    // utils/useRefetchOnFocus. Throttled, and it never runs while the tab
    // is hidden.
    useRefetchOnFocus(() => {
        if (state.status !== "in") return undefined;
        return load();
    });

    const signOut = useCallback(async () => {
        try {
            await api.post("/api/v1/login/logout");
        } catch (e) {
            // Even a failed call clears the local state. The cookies are
            // httpOnly so the browser cannot clear them itself, but leaving
            // somebody staring at an app they believe they have left is
            // worse than showing them the sign-in screen.
        }
        // THE WORDS SOMEBODY ADDED GO WITH THEM. A word in that list is
        // whatever their message needed, which on a shared laptop can be
        // a patient's surname, so it does not outlive the session. See
        // src/chat/autocorrect/myWords.js: the list is in this browser
        // only and there is no other copy to lose.
        forgetEverything();
        setState({ status: "out", data: null, notice: "" });
    }, []);

    // One person's own settings, held here because more than one screen
    // reads them and because the answer arrives with the session anyway.
    // Changed optimistically, then corrected by whatever the server stored:
    // a toggle that waits for a round trip feels broken.
    const savePrefs = useCallback(async (changes) => {
        setState((prev) => (prev.data
            ? { ...prev, data: { ...prev.data, prefs: { ...prev.data.prefs, ...changes } } }
            : prev));
        try {
            const data = await api.patch("/api/v1/login/me/prefs", changes);
            setState((prev) => (prev.data
                ? { ...prev, data: { ...prev.data, prefs: data.prefs } }
                : prev));
            return { ok: true };
        } catch (e) {
            // Put it back. A setting that looks saved and is not is worse
            // than one that says it could not be.
            await load();
            return { ok: false, message: e.message };
        }
    }, [load]);

    const value = useMemo(
        () => ({
            status: state.status,
            notice: state.notice,
            viewer: state.data ? state.data.viewer : null,
            can: state.data ? state.data.can : null,
            tiles: state.data ? state.data.tiles : [],
            mailboxUrl: state.data ? state.data.mailboxUrl : "",
            portalUrl: state.data ? state.data.portalUrl : "",
            // The composer's limit, set by an admin and sent with the
            // session so the box and the server agree. 8000 is what the
            // app ships with, used until /me has answered.
            messageMaxChars: (state.data && Number(state.data.messageMaxChars)) || 8000,
            // How long a message may be edited for, in hours. 0 means
            // editing is off, so this one cannot fall back with || : zero
            // is a real answer and the shipped 24 is only for "we have not
            // asked /me yet".
            messageEditWindowHours: (state.data && Number.isFinite(Number(state.data.messageEditWindowHours)))
                ? Number(state.data.messageEditWindowHours)
                : 24,
            prefs: (state.data && state.data.prefs) || {},
            savePrefs,
            refresh: load,
            signOut,
        }),
        [state, load, signOut, savePrefs]
    );

    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
    const value = useContext(SessionContext);
    if (!value) throw new Error("useSession must be used inside a SessionProvider");
    return value;
}
