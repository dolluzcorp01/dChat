// ============================================================================
//  A PICTURE, FULL SIZE.
//
//  NO NEW DOOR. The viewer does not fetch anything the thumbnail could not
//  already fetch: it is handed the blob the thumbnail made, or it asks for
//  one the same way, through the signed-link route that checks the
//  conversation first. There is no URL here that skips a permission check,
//  and nothing is cached beyond the life of this component.
//
//  ESCAPE CLOSES IT, so does the cross, so does clicking the dark around
//  the picture. All three, because people reach for all three.
//
//  FOCUS IS TAKEN AND GIVEN BACK. While it is open, Tab stays inside it,
//  and closing it puts focus back on the thumbnail that opened it. A
//  viewer that drops somebody at the top of the page is a viewer people
//  stop opening.
// ============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiX, FiDownload } from "react-icons/fi";

import { fetchAttachment } from "../api";
import { sizeLabel } from "./Attachment";

export default function ImageViewer({ attachment, src, onClose }) {
    const [url, setUrl] = useState(src || null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const ownUrl = useRef(null);
    const panel = useRef(null);
    const closeButton = useRef(null);

    // If the thumbnail already had the bytes, they are reused. If it did
    // not, the same permission check runs again here.
    useEffect(() => {
        if (src) return undefined;
        let alive = true;
        fetchAttachment(attachment.attachment_id, { inline: true })
            .then((got) => {
                if (!alive) return;
                ownUrl.current = URL.createObjectURL(got.blob);
                setUrl(ownUrl.current);
            })
            .catch((e) => { if (alive) setError(e.message); });
        return () => { alive = false; };
    }, [attachment.attachment_id, src]);

    // Only the one this component made. The thumbnail's belongs to the
    // thumbnail and revoking it would blank the picture behind this one.
    useEffect(() => () => {
        if (ownUrl.current) URL.revokeObjectURL(ownUrl.current);
    }, []);

    const shut = useCallback(() => onClose(), [onClose]);

    useEffect(() => {
        if (closeButton.current) closeButton.current.focus();

        function onKey(e) {
            if (e.key === "Escape") {
                e.preventDefault();
                shut();
                return;
            }
            if (e.key !== "Tab" || !panel.current) return;

            const stops = panel.current.querySelectorAll("button, [href], input, [tabindex]:not([tabindex='-1'])");
            if (!stops.length) return;
            const first = stops[0];
            const last = stops[stops.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }

        document.addEventListener("keydown", onKey);
        // The page behind must not scroll under an open viewer.
        const was = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.removeEventListener("keydown", onKey);
            document.body.style.overflow = was;
        };
    }, [shut]);

    async function download() {
        setSaving(true);
        setError("");
        try {
            const got = await fetchAttachment(attachment.attachment_id);
            const href = URL.createObjectURL(got.blob);
            const link = document.createElement("a");
            link.href = href;
            link.download = attachment.name || "image";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(href), 10000);
        } catch (e) {
            setError(e.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div
            className="dz-viewer"
            role="dialog"
            aria-modal="true"
            aria-label={attachment.name}
            onMouseDown={(e) => { if (e.target === e.currentTarget) shut(); }}
        >
            <div className="dz-viewer-panel" ref={panel}>
                <div className="dz-viewer-head">
                    <span className="dz-viewer-name" title={attachment.name}>
                        {attachment.name}
                        <span className="dz-viewer-size"> - {sizeLabel(attachment.size_bytes)}</span>
                    </span>
                    <div className="dz-viewer-tools">
                        <button
                            type="button"
                            className="dz-button dz-button--quiet dz-button--small"
                            onClick={download}
                            disabled={saving}
                            title={saving ? "Saving" : "Download this picture"}
                        >
                            <FiDownload aria-hidden="true" /> {saving ? "Saving" : "Download"}
                        </button>
                        <button
                            type="button"
                            className="dz-icon-button"
                            ref={closeButton}
                            onClick={shut}
                            title="Close. Escape also closes it"
                            aria-label="Close"
                        >
                            <FiX aria-hidden="true" />
                        </button>
                    </div>
                </div>

                <div className="dz-viewer-stage">
                    {error
                        ? <p className="dz-viewer-error">{error}</p>
                        : url
                            ? <img src={url} alt={attachment.name} />
                            : <p className="dz-viewer-waiting">Opening</p>}
                </div>
            </div>
        </div>
    );
}
