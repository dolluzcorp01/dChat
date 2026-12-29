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

// ── Files ────────────────────────────────────────────────────────────────
// UPLOADS USE XMLHttpRequest, not fetch, and this is the one place in the
// app that does. fetch has no upload progress event, and a twenty-five
// megabyte file with no progress bar is a frozen screen. XHR has had one
// since before fetch existed.
//
// Returns a promise AND a cancel. Cancelling has to reach the request
// itself, not just stop listening to it: a person who presses the cross
// expects the upload to stop using their connection.
export function uploadFiles(path, files, { onProgress } = {}) {
    const form = new FormData();
    for (const file of files) form.append("files", file, file.name);

    const request = new XMLHttpRequest();

    const done = new Promise((resolve, reject) => {
        request.open("POST", `${API_BASE}${path}`);
        request.withCredentials = true;          // the session cookie, as above

        request.upload.addEventListener("progress", (e) => {
            if (typeof onProgress === "function" && e.lengthComputable) {
                onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
            }
        });

        request.addEventListener("load", () => {
            let payload = {};
            try { payload = JSON.parse(request.responseText); } catch { payload = {}; }

            if (request.status >= 200 && request.status < 300) {
                if (typeof onProgress === "function") onProgress(100);
                resolve(payload);
                return;
            }

            // A PER FILE VERDICT IS AN ANSWER, NOT A FAILURE. The upload
            // route judges each file on its own and replies with what it
            // stored and what it refused and why. When nothing was
            // stored that reply carries a 400, and treating it as a
            // thrown error threw the reasons away: the screen fell back
            // to "That file could not be uploaded" and the person never
            // learned that .jsx is not an allowed type.
            if (request.status === 400 && Array.isArray(payload.refused)) {
                if (typeof onProgress === "function") onProgress(100);
                resolve(payload);
                return;
            }
            if (request.status === 401) onSessionEnded(payload.message);
            reject(new ApiError(
                payload.message || "That file could not be uploaded.",
                request.status,
                payload
            ));
        });

        request.addEventListener("error", () =>
            reject(new ApiError("dChat is not responding. Check your connection and try again.", 0)));
        request.addEventListener("abort", () =>
            reject(Object.assign(new ApiError("Upload cancelled.", 0), { cancelled: true })));

        request.send(form);
    });

    return { done, cancel: () => request.abort() };
}

// A VOICE NOTE, which is one recording and not a batch of files.
//
// Its own function rather than a flag on uploadFiles, because almost
// nothing about it is the same: one part named "voice" instead of many
// named "files", two extra fields the server needs (how long it is and the
// bars the browser measured), no progress bar worth drawing for a ten
// second recording, and one answer rather than a stored-and-refused list.
// The only thing shared is the session cookie and the shape of an error.
//
// XHR here too, for one reason only: the same error handling as above,
// including the 401 that ends a session.
export function uploadVoice(path, blob, name, { durationMs, waveform }) {
    const form = new FormData();
    form.append("voice", blob, name);
    form.append("duration_ms", String(Math.max(0, Math.floor(durationMs || 0))));
    form.append("waveform", String(waveform || ""));

    return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", `${API_BASE}${path}`);
        request.withCredentials = true;

        request.addEventListener("load", () => {
            let payload = {};
            try { payload = JSON.parse(request.responseText); } catch { payload = {}; }

            if (request.status >= 200 && request.status < 300) {
                resolve(payload);
                return;
            }
            if (request.status === 401) onSessionEnded(payload.message);
            reject(new ApiError(
                payload.message || "That recording could not be sent.",
                request.status,
                payload
            ));
        });

        request.addEventListener("error", () =>
            reject(new ApiError("dChat is not responding. Check your connection and try again.", 0)));

        request.send(form);
    });
}

// A link, then the bytes, in one call.
//
// THE BYTES ARE FETCHED RATHER THAN PUT IN AN <img src> OR A LINK HREF. In
// development the API is on another port, and a browser does not send
// cookies to another origin from an image tag or a plain navigation. Going
// through fetch means one code path that works in development and in
// production, and it means the short-lived link is used once, by this
// browser, and is never left sitting in the address bar or in history.
export async function fetchAttachment(attachmentId, { inline = false } = {}) {
    const link = await request(
        `/api/v1/attachments/${attachmentId}/link${inline ? "?inline=1" : ""}`,
        { method: "GET" }
    );

    const response = await fetch(`${API_BASE}${link.url}`, { credentials: "include" });
    if (!response.ok) {
        if (response.status === 401) onSessionEnded();
        throw new ApiError("That file could not be opened.", response.status);
    }

    return { blob: await response.blob(), attachment: link.attachment };
}

// A file the server builds on the spot: an Excel export, a chat export.
//
// Same reasoning as fetchAttachment, and one more: these routes are POSTs
// or carry a session cookie that a plain <a download> would not send across
// origins in development. The browser is handed a blob it already has
// rather than a URL it would have to fetch again without the cookie.
//
// Returns nothing and throws on failure, so the caller can say what went
// wrong rather than leaving somebody looking at a button that did nothing.
// EVERY DOWNLOAD CARRIES THE READER'S ZONE. Sir settled it on 22
// December: an export uses the device zone of whoever pressed Export,
// and the file says which zone that was. The server cannot know it, so
// the browser tells it, on every export without anybody remembering to.
//
// A query parameter rather than a header, so a plain GET stays a plain
// GET with no preflight in front of it. The server validates the name
// and falls back to India on anything it does not recognise, because an
// export that errors is worse than one with a stated zone on it.
function withZone(path) {
    let zone = "";
    try {
        zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (e) {
        zone = "";
    }
    if (!zone) return path;
    return `${path}${path.includes("?") ? "&" : "?"}tz=${encodeURIComponent(zone)}`;
}

export async function downloadFile(path, { method = "GET", body = null } = {}) {
    const response = await fetch(`${API_BASE}${withZone(path)}`, {
        method,
        credentials: "include",
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });

    if (!response.ok) {
        if (response.status === 401) onSessionEnded();
        const said = await response.json().catch(() => ({}));
        throw new ApiError(said.message || "That could not be downloaded.", response.status);
    }

    // The name the server chose, which carries the date and the kind of
    // export. Falling back to something readable rather than to "download".
    const disposition = response.headers.get("content-disposition") || "";
    const match = /filename="([^"]+)"/.exec(disposition);
    const name = match ? match[1] : "dchat-export";

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Freed on the next tick: revoking it immediately can beat the click in
    // some browsers and the file arrives empty.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export { API_BASE };
