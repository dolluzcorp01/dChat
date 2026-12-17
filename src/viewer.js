// Who is looking at the app, and what they are allowed to see.
//
// SCAFFOLDING. There is no sign-in yet; that is phase 1 step 5. This file
// exists so the shell can be built against the real shape of the answer
// instead of against nothing, and so the three views in the F1 screens can be
// checked side by side before any of them is reachable for real.
//
// WHEN STEP 5 LANDS, this file is replaced by a context fed from GET /me.
// The shape below is the contract: the rail and every screen read these
// fields and nothing else, so swapping the source is one file.
//
// NOTHING HERE IS A PERMISSION. It decides what is drawn, never what is
// allowed. Every allowed-or-not decision is made on the server, on every
// request and every socket event. A person who edits these values in their
// browser changes what their own menu looks like and gains nothing.

const DOLLUZ = "dolluz";
const CLIENT = "client";

// The three views the F1 screens show. Pick one with ?as=client, ?as=employee
// or ?as=admin in the address bar. Anything else, including nothing, gives
// the employee view.
const VIEWS = {
    client: {
        name: "Client lead",
        initials: "CL",
        side: CLIENT,
        role: "user",
        org: "Client company",
        // A client has no Mailbox, and the dEpr tile is hidden in this build,
        // so a client has no tiles at all. The Apps icon disappears with
        // them, rather than opening an empty grid. See plan 1.2.
        appTiles: [],
    },
    employee: {
        name: "Dolluz employee",
        initials: "DE",
        side: DOLLUZ,
        role: "user",
        org: "Dolluz Corp",
        // Real tiles come from the launcher endpoint, filtered on the server
        // by what the person is actually granted in dAdmin. These stand in.
        appTiles: ["dAttendance", "dAssist", "dBug", "dForms", "dTime", "dSlip"],
    },
    admin: {
        name: "Dolluz admin",
        initials: "DA",
        side: DOLLUZ,
        role: "admin",
        org: "Dolluz Corp",
        appTiles: ["dAttendance", "dAssist", "dBug", "dForms", "dTime", "dSlip", "dSpr"],
    },
};

export function getViewer() {
    let requested = "";
    try {
        requested = new URLSearchParams(window.location.search).get("as") || "";
    } catch {
        // No window, or an address the browser will not parse. Fall through
        // to the default rather than failing to render anything at all.
    }
    return VIEWS[requested] || VIEWS.employee;
}

// What the rail may show this person. Derived here rather than in the rail,
// so the rule lives in one place and the rail just draws what it is given.
export function capabilities(viewer) {
    const isDolluz = viewer.side === DOLLUZ;
    const isAdmin = viewer.role === "admin" || viewer.role === "subadmin";

    return {
        // Everyone, always.
        chats: true,
        escalations: true,
        files: true,
        people: true,

        // Dolluz people only. Never a client, under any role. This is a
        // locked rule in Settings, not a preference.
        mailbox: isDolluz,

        // Only when there is something behind it. An empty launcher is a dead
        // end that reads as a fault.
        apps: viewer.appTiles.length > 0,

        // F2. Admins and sub-admins, and for a sub-admin the page itself is
        // scoped to their assigned clients and teams on the server.
        commandCentre: isAdmin,
    };
}

export const VIEW_NAMES = Object.keys(VIEWS);
