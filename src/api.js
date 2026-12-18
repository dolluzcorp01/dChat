// Every call to the dChat API goes through here.
//
// Three reasons it is one function rather than fetch scattered about:
//
//   1. Cookies. The session is an httpOnly cookie, which fetch does not send
//      cross origin unless told to. In development the front end is on 3000
//      and the API on 4015, so "told to" is not optional.
//
//   2. One place to notice that a session has ended. The server answers 401
//      the moment somebody is revoked, deactivated or has dChat switched off,
//      and that can happen in the middle of a session rather than at sign-in.
//      Every caller would otherwise have to remember to handle it.
//
//   3. One place for the shape of an error. Every route in dChat answers
//      with a JSON body carrying a readable `message`, so the screen has
//      something to show that is not "Error".

const API_BASE =
    (process.env.REACT_APP_API || "").trim() ||
    (process.env.NODE_ENV === "development" ? "http://localhost:4015" : "");

// Set by the session provider. Called when the server says a session has
// ended, so the whole app can go back to the sign-in screen at once rather
// than each screen discovering it separately.
let onSessionEnded = () => {};
export function setSessionEndedHandler(fn) {
    onSessionEnded = typeof fn === "function" ? fn : () => {};
}

export class ApiError extends Error {
    constructor(message, status, body) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.body = body || {};
    }
}

async function request(path, { method = "GET", body, signal } = {}) {
    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, {
            method,
            signal,
            // The session cookie. Without this the server sees every request
            // as a stranger.
            credentials: "include",
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch (e) {
        if (e.name === "AbortError") throw e;
        // The server is not answering at all. Distinguished from a server
        // that answered with a problem, because the two need different
        // advice on screen.
        throw new ApiError("dChat is not responding. Check your connection and try again.", 0);
    }

    let payload = {};
    try {
        payload = await response.json();
    } catch (e) {
        payload = {};
    }

    if (response.ok) return payload;

    if (response.status === 401) onSessionEnded(payload.message);

    throw new ApiError(
        payload.message || "Something went wrong. Try again.",
        response.status,
        payload
    );
}

export const api = {
    get: (path, options) => request(path, { ...options, method: "GET" }),
    post: (path, body, options) => request(path, { ...options, method: "POST", body: body || {} }),
    patch: (path, body, options) => request(path, { ...options, method: "PATCH", body: body || {} }),
    // `del` rather than `delete`, which is a reserved word and cannot be a
    // bare property name in every context this object is used from.
    del: (path, options) => request(path, { ...options, method: "DELETE" }),
};

export { API_BASE };
