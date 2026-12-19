// ============================================================================
//  ONE FILE, UNDER A MESSAGE.
//
//  TWO SHAPES. A picture draws itself. Everything else is a row: an icon, a
//  name, a type and a size, with a Download button. That is what the F1
//  screens draw and it is also the honest split: a thumbnail of a
//  spreadsheet tells nobody anything.
//
//  NOTHING LOADS UNTIL IT IS SEEN. A conversation scrolled back through a
//  year must not fetch two hundred images, so the picture asks for its
//  bytes only when it comes into view. Until then it is a box of the right
//  size, which is why the server records the dimensions: the conversation
//  does not jump about as pictures arrive.
//
//  THE BYTES COME THROUGH THE API, as a blob, never as a URL in the markup.
//  The reasoning is in src/api.js: a link in an <img src> would not carry
//  the session in development, and a link in the address bar outlives the
//  moment it was for. The blob URL is released when this leaves the screen.
// ============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiDownload, FiFile, FiImage, FiAlertCircle } from "react-icons/fi";

import { fetchAttachment } from "../api";
import ImageViewer from "./ImageViewer";

export function sizeLabel(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// "Quarter report.pdf" -> "PDF". The extension, which is what somebody
// glances at, rather than the mime type, which is for the machine.
function typeLabel(name, mime) {
    const dot = String(name || "").lastIndexOf(".");
    if (dot >= 0) return String(name).slice(dot + 1).toUpperCase();
    return String(mime || "File").split("/").pop().toUpperCase();
}

export default function Attachment({ attachment }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [src, setSrc] = useState(null);
    const [open, setOpen] = useState(false);
    const holder = useRef(null);
    const opener = useRef(null);
    const urlRef = useRef(null);

    const isImage = Boolean(attachment.is_image);

    // Released on the way out. A blob URL that is never revoked keeps the
    // whole file in memory for as long as the tab is open.
    useEffect(() => () => {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    }, []);

    const loadPicture = useCallback(async () => {
        if (urlRef.current || busy) return;
        setBusy(true);
        try {
            const got = await fetchAttachment(attachment.attachment_id, { inline: true });
            urlRef.current = URL.createObjectURL(got.blob);
            setSrc(urlRef.current);
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }, [attachment.attachment_id, busy]);

    // Only when it comes into view.
    useEffect(() => {
        if (!isImage || src) return undefined;
        const node = holder.current;
        if (!node) return undefined;

        // A browser without IntersectionObserver loads it straight away,
        // which is the old behaviour and still correct, only less careful.
        if (typeof IntersectionObserver !== "function") {
            loadPicture();
            return undefined;
        }

        const watcher = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) {
                watcher.disconnect();
                loadPicture();
            }
        }, { rootMargin: "200px" });

        watcher.observe(node);
        return () => watcher.disconnect();
    }, [isImage, src, loadPicture]);

    async function download() {
        setBusy(true);
        setError("");
        try {
            const got = await fetchAttachment(attachment.attachment_id);
            const url = URL.createObjectURL(got.blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = attachment.name || "file";
            document.body.appendChild(link);
            link.click();
            link.remove();
            // Given back after the browser has had the moment it needs to
            // start the save.
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    if (isImage) {
        // The box keeps the picture's shape before the bytes arrive, so
        // nothing below it moves when they do. Capped so a tall photograph
        // does not fill the conversation.
        const w = Number(attachment.width_px) || 0;
        const h = Number(attachment.height_px) || 0;
        const ratio = w && h ? `${w} / ${h}` : "4 / 3";

        return (
            <figure className="dz-attach dz-attach--image" ref={holder}>
                <button
                    type="button"
                    className="dz-attach-picture"
                    style={{ aspectRatio: ratio }}
                    ref={opener}
                    // PRESS OPENS IT, it does not save it. Saving was what
                    // this did and it was the wrong verb: a thumbnail of a
                    // scan is something to look at first and keep second.
                    // Download is in the viewer.
                    onClick={() => setOpen(true)}
                    title={`${attachment.name} - ${sizeLabel(attachment.size_bytes)}. Press to see it full size.`}
                >
                    {src
                        ? <img src={src} alt={attachment.name} />
                        : <span className="dz-attach-waiting">
                            {error ? <FiAlertCircle aria-hidden="true" /> : <FiImage aria-hidden="true" />}
                        </span>}
                </button>
                <figcaption className="dz-attach-caption">
                    {error || `${attachment.name} - ${sizeLabel(attachment.size_bytes)}`}
                </figcaption>

                {open && (
                    <ImageViewer
                        attachment={attachment}
                        src={src}
                        onClose={() => {
                            setOpen(false);
                            // Back where it came from, not the top of the
                            // page.
                            if (opener.current) opener.current.focus();
                        }}
                    />
                )}
            </figure>
        );
    }

    return (
        <div className="dz-attach dz-attach--file">
            <span className="dz-attach-icon" aria-hidden="true"><FiFile /></span>
            <span className="dz-attach-what">
                <span className="dz-attach-name" title={attachment.name}>{attachment.name}</span>
                <span className="dz-attach-meta">
                    {typeLabel(attachment.name, attachment.mime_type)} - {sizeLabel(attachment.size_bytes)}
                </span>
                {error && <span className="dz-attach-error">{error}</span>}
            </span>
            <button
                type="button"
                className="dz-button dz-button--quiet dz-button--small"
                onClick={download}
                disabled={busy}
                title={busy ? "Opening" : `Download ${attachment.name}`}
            >
                <FiDownload aria-hidden="true" /> {busy ? "Opening" : "Download"}
            </button>
        </div>
    );
}
