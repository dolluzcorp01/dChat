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
import { connectRealtime, disconnectRealtime } from "./realtime";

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
        });

        return () => disconnectRealtime();
        // Only on the way in and the way out. Re-running on every change to
        // state would tear the connection down and rebuild it for a changed
        // notice, which is a reconnect storm waiting to happen.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.status]);

    const signOut = useCallback(async () => {
        try {
            await api.post("/api/v1/login/logout");
        } catch (e) {
            // Even a failed call clears the local state. The cookies are
            // httpOnly so the browser cannot clear them itself, but leaving
            // somebody staring at an app they believe they have left is
            // worse than showing them the sign-in screen.
        }
        setState({ status: "out", data: null, notice: "" });
    }, []);

    const value = useMemo(
        () => ({
            status: state.status,
            notice: state.notice,
            viewer: state.data ? state.data.viewer : null,
            can: state.data ? state.data.can : null,
            tiles: state.data ? state.data.tiles : [],
            mailboxUrl: state.data ? state.data.mailboxUrl : "",
            portalUrl: state.data ? state.data.portalUrl : "",
            refresh: load,
            signOut,
        }),
        [state, load, signOut]
    );

    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
    const value = useContext(SessionContext);
    if (!value) throw new Error("useSession must be used inside a SessionProvider");
    return value;
}
