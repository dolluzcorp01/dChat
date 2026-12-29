// The Apps launcher: shortcuts out to the other Dolluz apps.
//
// Three pieces, one list of tiles behind all of them:
//
//   AppsGrid   the tiles themselves, used by both of the others.
//   AppsPanel  the rail entry and the panel that drops out of it, which is
//              what the F1 "Apps and Mailbox" screen draws on the web.
//   AppsPage   the same grid as a page, which is how the phone tab bar's
//              overflow reaches it. Round C turns this into the F1 phone
//              sheet with the Mailbox card on top.
//
// NOTHING IS DECIDED HERE. The tiles arrive from the server already
// filtered by the Access Center grants, and a tile that is not in the list
// is not something this file hides, it is something the server never sent.
// A person is never handed a link to an app they have no account on.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiGrid, FiMail } from "react-icons/fi";
import { useLocation } from "react-router-dom";
import { useSession } from "../session";
import "./Apps.css";

// rel="noreferrer" as well as noopener: these open the suite's own apps and
// there is no reason to tell them which dChat screen somebody came from.
function Tile({ tile }) {
    return (
        <a
            className="dz-app-tile"
            href={tile.url}
            target="_blank"
            rel="noopener noreferrer"
        >
            <span className="dz-app-badge" style={{ background: tile.colour }}>
                {tile.badge}
            </span>
            <span className="dz-app-name">{tile.label}</span>
            {tile.maintenance && (
                // Said rather than hidden. An app down for an hour is still
                // this person's app, and a tile that quietly vanished would
                // look like access had been taken away.
                <span className="dz-app-note">Down for maintenance</span>
            )}
        </a>
    );
}

export function AppsGrid({ tiles, footer = true }) {
    if (!tiles || !tiles.length) return null;
    return (
        <>
            <div className="dz-app-grid">
                {tiles.map((t) => (
                    <Tile key={t.app} tile={t} />
                ))}
            </div>
            {footer && (
                <p className="dz-app-foot">
                    Showing the apps granted to you in Access Center. You sign in
                    inside each app.
                </p>
            )}
        </>
    );
}

// A COMPONENT, not an element placed twice. The rail and the phone tab bar
// are both in the document at every width and CSS decides which is seen, so
// a single shared ref would make "click outside closes it" answer for
// whichever mounted last. The avatar menu learned this the hard way; see
// AppShell.js.
//
// THE PANEL IS NOT INSIDE THE RAIL, AND THAT IS THE WHOLE POINT.
//
// It used to be: the panel was a child of the button's wrapper, which sits
// in the rail's scrolling list. Absolutely positioning a child of a
// scrolling box does not lift it out of that box. It made the list overflow
// in BOTH directions, so opening Apps gave the rail a vertical and a
// horizontal scrollbar, pushed "Escalations" out of sight, and left the
// panel itself clipped to an 84px strip where it could not be seen at all.
//
// So the panel goes through a portal to the end of the document and is
// placed with fixed coordinates worked out from where the button actually
// is. It is a layer BESIDE the rail, exactly as F1 page 9 draws it, and the
// rail cannot be made to scroll by it in any direction. The button stays
// where it is: only the panel moves out.
export function AppsPanel({ variant = "rail" }) {
    const { tiles } = useSession();
    const [open, setOpen] = useState(false);
    const [place, setPlace] = useState(null);
    const wrapRef = useRef(null);
    const panelRef = useRef(null);
    const location = useLocation();

    // Where the panel sits: beside the rail, lined up with the button, and
    // never off the top or the bottom of the window. Worked out from the
    // real boxes rather than assumed, so a short window, a tightened rail
    // and a zoomed page all land somewhere sensible.
    const measure = useCallback(() => {
        const button = wrapRef.current;
        if (!button) return;

        const b = button.getBoundingClientRect();
        const rail = button.closest(".dz-rail") || button.closest(".dz-tabbar");
        const r = rail ? rail.getBoundingClientRect() : b;
        const panel = panelRef.current;
        const h = panel ? panel.offsetHeight : 320;
        const GAP = 10;
        const EDGE = 12;

        const top = Math.max(
            EDGE,
            Math.min(b.top - 24, window.innerHeight - h - EDGE)
        );
        setPlace({ left: Math.round(r.right + GAP), top: Math.round(top) });
    }, []);

    // Measured once it is in the document, so the height is the real one,
    // then again whenever the window moves under it.
    useEffect(() => {
        if (!open) {
            setPlace(null);
            return undefined;
        }
        measure();
        const again = () => measure();
        window.addEventListener("resize", again);
        window.addEventListener("scroll", again, true);
        return () => {
            window.removeEventListener("resize", again);
            window.removeEventListener("scroll", again, true);
        };
    }, [open, measure]);

    useEffect(() => {
        if (!open) return undefined;
        // The panel is no longer inside the wrapper, so "outside" has to
        // mean outside BOTH of them or every click in the panel would
        // close it.
        const onDown = (e) => {
            const inButton = wrapRef.current && wrapRef.current.contains(e.target);
            const inPanel = panelRef.current && panelRef.current.contains(e.target);
            if (!inButton && !inPanel) setOpen(false);
        };
        const onKey = (e) => {
            if (e.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    // A route change must not leave the panel hanging over the new page.
    // Only a real change: the app opens on "/" and redirects to "/chats".
    const lastPath = useRef(location.pathname);
    useEffect(() => {
        if (lastPath.current === location.pathname) return;
        lastPath.current = location.pathname;
        setOpen(false);
    }, [location.pathname]);

    // The rail entry is only drawn when the server said there are tiles, so
    // this should never be empty. If it somehow is, an empty panel is worse
    // than no panel.
    if (!tiles || !tiles.length) return null;

    const panel = (
        <div
            className="dz-apps-panel"
            role="dialog"
            aria-label="Apps"
            ref={panelRef}
            // Hidden until it has been measured, so it never flashes in the
            // top left corner on the way to where it belongs.
            style={place ? { left: place.left, top: place.top } : { visibility: "hidden" }}
        >
            <div className="dz-apps-head">
                <h2>Apps</h2>
                <span className="dz-apps-hint">Opens in a new tab</span>
            </div>
            <AppsGrid tiles={tiles} />
        </div>
    );

    return (
        <>
            <button
                type="button"
                ref={wrapRef}
                className={`dz-rail-link dz-rail-link--${variant}${open ? " is-active" : ""}`}
                onClick={() => setOpen((was) => !was)}
                aria-expanded={open}
                aria-haspopup="dialog"
            >
                <span className="dz-rail-icon" aria-hidden="true">
                    <FiGrid />
                </span>
                <span className="dz-rail-label">Apps</span>
            </button>

            {/* Out of the rail entirely. See the note above the component. */}
            {open && createPortal(panel, document.body)}
        </>
    );
}

// THE PHONE APPS SHEET, F1 page 10. The page behind /apps, which is what a
// phone reaches from the tab bar and what the rail's panel becomes at a
// narrow width.
//
// Three parts, top to bottom, exactly as the screen has them: who is signed
// in, the Mailbox card, and "YOUR DOLLUZ APPS" over the tiles.
//
// THE MAILBOX CARD IS NOT A TILE. It is first, it is wider, and it says what
// tapping it does, because on a phone it hands over to an installed app
// rather than opening a page. A client has no Mailbox at all - no card, not
// a greyed one - which is what the client view on sir's screen shows.
export default function AppsPage() {
    const { tiles, viewer, mailboxUrl } = useSession();
    const isClient = Boolean(viewer && viewer.kind === "client");
    const kind = isClient ? "client" : "employee";

    return (
        <div className="dz-apps-page">
            <div className="dz-apps-head">
                <h2>Apps</h2>
            </div>
            {viewer && (
                <p className="dz-apps-who">
                    Signed in as {viewer.name} ({kind})
                </p>
            )}

            {!isClient && mailboxUrl && (
                <a
                    className="dz-apps-mail"
                    href={mailboxUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    <span className="dz-apps-mail-icon">
                        <FiMail aria-hidden="true" />
                    </span>
                    <span className="dz-apps-mail-text">
                        <span className="dz-apps-mail-name">Mailbox</span>
                        <span className="dz-apps-mail-note">
                            Opens the Zoho Mail app, or mail.zoho.com if not installed
                        </span>
                    </span>
                </a>
            )}

            <h3 className="dz-apps-section">Your Dolluz apps</h3>

            {tiles && tiles.length ? (
                <AppsGrid tiles={tiles} footer={false} />
            ) : (
                <p className="dz-app-foot">
                    {isClient
                        // A client has no Access Center row, so pointing them
                        // at it would be an instruction they cannot follow.
                        ? "No apps have been shared with you yet."
                        : "You have not been granted any Dolluz apps yet. "
                          + "Access Center in dAdmin is where that is set."}
                </p>
            )}

            <p className="dz-app-foot">
                Apps open in your phone's browser. Sign in there with the same
                work email.
            </p>
        </div>
    );
}
