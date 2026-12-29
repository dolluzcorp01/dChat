// ============================================================================
//  WHAT A FILE ACTUALLY IS, and whether it is allowed.
//
//  THREE THINGS HAVE TO AGREE: the extension on the name, the type the
//  browser declared, and the first bytes of the file. A browser's declared
//  type is a hint typed by whoever sent the request, so on its own it says
//  nothing. An extension is part of a name a person chose. The bytes are
//  the only one of the three that cannot be renamed, so the bytes decide,
//  and the other two must not contradict them.
//
//  That is what stops the ordinary version of this attack: an executable
//  called invoice.pdf. The extension says pdf, the declared type says pdf,
//  the first four bytes say MZ, and the file is refused.
//
//  THE ALLOWLIST IS A SETTING, not a constant. An admin chooses it in
//  dAdmin. What is constant is this table of what each name MEANS: which
//  byte signatures count as a pdf, and which declared types are honest for
//  one. A type nobody has taught this file cannot be allowed by typing it
//  into the setting, which is the right way round: widening the list is an
//  admin's decision, and teaching the server a new format is not.
//
//  SVG IS NOT HERE AND WILL NOT BE. It is a document that can carry script,
//  so it is an HTML page wearing a picture's name. Neither is any archive:
//  a zip is a container whose contents nothing here has looked at.
//
//  EXIF IS STRIPPED BY RE-ENCODING, not by editing the file. A photograph
//  taken on a phone carries the place it was taken, the time, the device
//  and sometimes the owner's name. In this business that can be a patient's
//  home. Re-encoding through sharp produces an image built from the pixels
//  alone, so there is no metadata left to have missed one of.
//
//  WHAT IS NOT STRIPPED, AND IS WRITTEN DOWN RATHER THAN QUIETLY TRUE: a
//  PDF or an Office document still carries whatever its author put in it,
//  which is usually a name and an organisation. Addressed later; noted in
//  docs/PLAN.md so it is not discovered by somebody reading a report.
// ============================================================================

const sharp = require("sharp");
const heicConvert = require("heic-convert");

// ── The formats this server knows ────────────────────────────────────────
// extensions: what the name may end in.
// mimes:      what the browser may honestly call it.
// magic:      byte signatures, as [offset, bytes]. One match is enough.
// image:      whether it goes through the re-encoder.
const FORMATS = {
    pdf: {
        label: "PDF",
        extensions: ["pdf"],
        mimes: ["application/pdf"],
        magic: [[0, "25504446"]],                       // %PDF
    },
    png: {
        label: "PNG image",
        extensions: ["png"],
        mimes: ["image/png"],
        magic: [[0, "89504e470d0a1a0a"]],
        image: "png",
    },
    jpg: {
        label: "JPEG image",
        extensions: ["jpg", "jpeg"],
        mimes: ["image/jpeg", "image/jpg"],
        magic: [[0, "ffd8ff"]],
        image: "jpeg",
    },
    // AN IPHONE PHOTO. Every picture an iPhone takes is one of these
    // unless its owner has gone into the settings and said otherwise, so
    // refusing them means refusing most photographs sent from a phone.
    //
    // It never reaches the disk as a heic. It is decoded and written out
    // as a JPEG, which is what the rest of the world can open, and the
    // re-encode is also what takes the metadata off: an iPhone photograph
    // carries the place it was taken, which in this business can be where
    // a patient lives. After the decode it is an ordinary jpg and is
    // treated as one, including by the name it is stored under.
    heic: {
        label: "iPhone photo",
        extensions: ["heic", "heif"],
        mimes: ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"],
        // An ISO base media file: four bytes of length, then "ftyp", then
        // the brand that says which flavour. The brand matters, because
        // the same container shape holds video and AVIF as well.
        magic: [[4, "66747970"]],                       // ftyp
        magicAlso: [
            [8, "68656963"], [8, "68656978"],           // heic heix
            [8, "68657663"], [8, "68657678"],           // hevc hevx
            [8, "6d696631"], [8, "6d736631"],           // mif1 msf1
            [8, "6865696d"], [8, "68656973"],           // heim heis
            [8, "6865766d"], [8, "68657673"],           // hevm hevs
        ],
        becomes: "jpg",
    },
    webp: {
        label: "WebP image",
        extensions: ["webp"],
        mimes: ["image/webp"],
        // RIFF....WEBP. The four bytes between are the length, so the two
        // halves are checked separately.
        magic: [[0, "52494646"]],
        magicAlso: [[8, "57454250"]],
        image: "webp",
    },
    gif: {
        label: "GIF image",
        extensions: ["gif"],
        mimes: ["image/gif"],
        magic: [[0, "474946383761"], [0, "474946383961"]],
        // NOT re-encoded. Re-encoding an animation through the stripper
        // would flatten it to one frame, which breaks the file to protect
        // metadata a GIF does not carry anyway.
    },
    // The modern Office formats are zip containers, so they all start PK.
    // The signature alone cannot tell a docx from a xlsx or from a plain
    // zip; the extension and the declared type do that, and the signature's
    // job here is only to refuse something that is not a container at all.
    docx: {
        label: "Word document",
        extensions: ["docx"],
        mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        magic: [[0, "504b0304"], [0, "504b0506"], [0, "504b0708"]],
    },
    xlsx: {
        label: "Excel workbook",
        extensions: ["xlsx"],
        mimes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
        magic: [[0, "504b0304"], [0, "504b0506"], [0, "504b0708"]],
    },
    pptx: {
        label: "PowerPoint deck",
        extensions: ["pptx"],
        mimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
        magic: [[0, "504b0304"], [0, "504b0506"], [0, "504b0708"]],
    },
    // ── VOICE NOTES ──────────────────────────────────────────────────
    //
    // THREE FORMATS BECAUSE THERE ARE THREE BROWSERS, not because anybody
    // chose a menu. A MediaRecorder writes webm with Opus in Chrome and
    // Edge, ogg with Opus in Firefox, and mp4 in Safari, and the browser
    // does not offer to write any of the others. Allowing one of them
    // would mean voice notes working on some laptops and not others.
    //
    // THEY ARE NOT IN THE FILE TYPES SETTING and must not be. The allowed
    // types an admin edits in dAdmin is about files people attach; these
    // are only ever reached by the voice note route, which passes its own
    // list. An admin who allowed "webm" for files would otherwise be
    // allowing video uploads without meaning to.
    //
    // NOT RE-ENCODED, and nothing is stripped. An audio file recorded by
    // the browser in the moment it is sent carries no author, no camera
    // and no location: there is no metadata here of the kind the image
    // stripper exists for, and re-encoding would need ffmpeg on the
    // server for no gain.
    webm: {
        label: "Voice note",
        extensions: ["webm"],
        mimes: ["audio/webm", "video/webm"],
        magic: [[0, "1a45dfa3"]],                       // EBML
        voice: true,
    },
    ogg: {
        label: "Voice note",
        extensions: ["ogg", "oga"],
        mimes: ["audio/ogg", "application/ogg"],
        magic: [[0, "4f676753"]],                       // OggS
        voice: true,
    },
    m4a: {
        label: "Voice note",
        extensions: ["m4a", "mp4"],
        mimes: ["audio/mp4", "audio/x-m4a", "video/mp4"],
        magic: [[4, "66747970"]],                       // ftyp
        voice: true,
    },

    // Text formats have no signature. There is nothing to check, so what is
    // checked instead is that the bytes are text: no NUL, and valid UTF-8.
    // That refuses a binary renamed to .csv, which is the case that matters.
    csv: {
        label: "CSV file",
        extensions: ["csv"],
        mimes: ["text/csv", "application/csv", "text/plain"],
        text: true,
    },
    txt: {
        label: "Text file",
        extensions: ["txt"],
        mimes: ["text/plain"],
        text: true,
    },
};

// THE VOICE LIST, built from the table rather than written out again, so
// a format added above cannot be forgotten here. The voice note route
// passes this as its `allowed` set; nothing else may.
const VOICE_KINDS = new Set(
    Object.keys(FORMATS).filter((k) => FORMATS[k].voice)
);

// Names an admin may put in the allowed types setting. "jpeg" is accepted
// as a spelling of "jpg" because somebody will write it.
const ALIASES = {
    jpeg: "jpg", doc: "docx", xls: "xlsx", ppt: "pptx", image: null,
    heif: "heic", hevc: "heic", iphone: "heic",
};

function formatNamed(word) {
    const key = String(word || "").trim().toLowerCase().replace(/^\./, "");
    if (!key) return null;
    const aliased = Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : key;
    if (!aliased) return null;
    return Object.prototype.hasOwnProperty.call(FORMATS, aliased) ? aliased : null;
}

// The setting, as a set of format names this server understands. A word in
// the setting that means nothing here is dropped rather than guessed at.
function allowedFrom(setting) {
    const out = new Set();
    for (const word of String(setting || "").split(/[,\s]+/)) {
        const name = formatNamed(word);
        // A VOICE FORMAT IS NEVER REACHED FROM THE SETTING, however it is
        // spelled there. They are browser recording containers, and webm
        // or mp4 in the file types list would quietly allow video uploads.
        if (name && !FORMATS[name].voice) out.add(name);
    }
    return out;
}

const extensionOf = (name) => {
    const dot = String(name || "").lastIndexOf(".");
    return dot < 0 ? "" : String(name).slice(dot + 1).toLowerCase();
};

function startsWith(buffer, offset, hex) {
    const bytes = Buffer.from(hex, "hex");
    if (buffer.length < offset + bytes.length) return false;
    return buffer.subarray(offset, offset + bytes.length).equals(bytes);
}

function looksLikeText(buffer) {
    // A sample is enough: a binary file renamed .csv has a NUL or an
    // invalid sequence long before its ten thousandth byte.
    const head = buffer.subarray(0, 10000);
    if (head.includes(0)) return false;
    return Buffer.compare(Buffer.from(head.toString("utf8"), "utf8"), head) === 0;
}

// Which format the BYTES say this is, among the ones allowed. Returns a
// name or null. The extension and the declared type are used only to
// choose between formats that share a signature, never to override one.
function sniff(buffer, name, declared, allowed) {
    const ext = extensionOf(name);
    const mime = String(declared || "").toLowerCase().split(";")[0].trim();

    for (const key of allowed) {
        const f = FORMATS[key];
        if (!f) continue;

        // The extension has to be one this format uses. Without this a pdf
        // renamed to .docx would pass as a pdf and arrive named .docx.
        if (!f.extensions.includes(ext)) continue;

        if (f.text) {
            if (!looksLikeText(buffer)) continue;
        } else {
            const ok = f.magic.some(([at, hex]) => startsWith(buffer, at, hex));
            if (!ok) continue;
            if (f.magicAlso && !f.magicAlso.some(([at, hex]) => startsWith(buffer, at, hex))) continue;
        }

        // The declared type may be absent or generic, which is common and
        // honest. It may not be a different real type: a file the browser
        // calls a png that is really a pdf is refused rather than renamed.
        if (mime && mime !== "application/octet-stream" && !f.mimes.includes(mime)) continue;

        return key;
    }
    return null;
}

// ── The whole check, as one call ─────────────────────────────────────────
// Returns either { ok: false, reason } with a sentence a person can act on,
// or { ok: true, ... } with the bytes to store, which for an image are not
// the bytes that arrived.
async function examine({ buffer, name, declaredType, allowed, maxBytes }) {
    if (!buffer || !buffer.length) {
        return { ok: false, reason: "That file is empty." };
    }
    if (buffer.length > maxBytes) {
        const mb = Math.round(maxBytes / (1024 * 1024));
        return { ok: false, reason: `That file is larger than the ${mb} MB limit.` };
    }
    if (!allowed.size) {
        return { ok: false, reason: "No file types are allowed. An admin sets the list in dAdmin." };
    }

    const kind = sniff(buffer, name, declaredType, allowed);
    if (!kind) {
        const ext = extensionOf(name);
        return {
            ok: false,
            // THE SENTENCE NAMES THE FILE'S OWN EXTENSION AND NOTHING
            // ELSE. It does not name what the file really turned out to
            // be: "that is actually a Windows program" is a useful
            // sentence for the wrong person. It does not list the allowed
            // types either, because that list is six or ten words long
            // and would bury the one word that matters; the screen puts
            // the list behind "See allowed types" instead, built from
            // allowed_labels below.
            reason: ext
                ? `This file type is not allowed (.${ext})`
                : "This file type is not allowed",
            not_allowed: true,
        };
    }

    let format = FORMATS[kind];
    let bytes = buffer;
    let width = null;
    let height = null;

    // A FORMAT THAT TURNS INTO ANOTHER ONE. An iPhone photo is decoded to
    // a JPEG here and is an ordinary jpg from this line on: stored as one,
    // named .jpg, sent as image/jpeg. Nobody downloading it needs an Apple
    // device to open it, and the JPEG the browser receives was built from
    // the pixels, so none of the photograph's own metadata survives.
    //
    // sharp is not asked to do this. Its published binaries read AVIF but
    // not the HEVC coding an iPhone writes, so the decode is a separate
    // library; the result then goes through sharp like any other picture.
    if (format.becomes) {
        try {
            const decoded = await heicConvert({
                buffer, format: "JPEG", quality: 0.92,
            });
            bytes = Buffer.from(decoded);
        } catch {
            return {
                ok: false,
                reason: "That photo could not be read. Send it as a JPEG instead.",
            };
        }
        kind = format.becomes;
        format = FORMATS[kind];
    }

    if (format.image) {
        try {
            // rotate() with no argument applies the EXIF orientation and
            // then drops it, so a photograph that was the right way up on a
            // phone is still the right way up with its metadata gone.
            const pipeline = sharp(bytes, { limitInputPixels: 50e6 }).rotate();
            const meta = await pipeline.metadata();
            width = meta.width || null;
            height = meta.height || null;

            // NO withMetadata CALL, deliberately. sharp writes no metadata
            // unless it is asked to, and withMetadata() is the call that
            // asks it to CARRY metadata over, including an empty-looking
            // withMetadata({}). Leaving it out is what strips EXIF, XMP and
            // the rest; adding it back is what would quietly stop stripping
            // them. There is a test that fails if anybody adds it.
            bytes = await pipeline
                .toFormat(format.image, format.image === "png" ? {} : { quality: 90 })
                .toBuffer();
        } catch {
            // An image sharp cannot open is not an image, whatever its
            // first bytes said.
            return { ok: false, reason: "That image could not be read. Try saving it again." };
        }

        if (bytes.length > maxBytes) {
            const mb = Math.round(maxBytes / (1024 * 1024));
            return { ok: false, reason: `That image is larger than the ${mb} MB limit once processed.` };
        }
    } else if (kind === "gif") {
        try {
            const meta = await sharp(buffer, { limitInputPixels: 50e6 }).metadata();
            width = meta.width || null;
            height = meta.height || null;
        } catch {
            return { ok: false, reason: "That image could not be read. Try saving it again." };
        }
    }

    return {
        ok: true,
        kind,
        label: format.label,
        mime: format.mimes[0],
        bytes,
        width_px: width,
        height_px: height,
        is_image: Boolean(format.image) || kind === "gif",
    };
}

// A name safe to store and to send back in a download header. The name is
// the person's, so it is kept as far as possible; what is taken out is the
// part of it that is an instruction rather than a name.
function safeName(raw, kind) {
    let name = String(raw || "")
        .replace(/[\u0000-\u001f\u007f]/g, "")      // control characters
        .replace(/[\\/]/g, "-")                      // path separators
        .replace(/^\.+/, "")                         // leading dots: no hidden files
        .trim()
        .slice(0, 180);

    if (!name) name = "file";

    // The extension is made to match what the bytes turned out to be, so a
    // file stored as a png is never named .jpg.
    const want = FORMATS[kind].extensions[0];
    if (!FORMATS[kind].extensions.includes(extensionOf(name))) {
        name = `${name}.${want}`;
    }
    return name;
}

// The allowed list in words a person reads, for the "See allowed types"
// tooltip: "PDF, Word document, JPEG image". Built from the same table
// the check uses, so the two can never drift apart.
function allowedLabels(allowed) {
    return [...allowed].map((k) => FORMATS[k].label);
}

module.exports = {
    FORMATS, VOICE_KINDS, allowedFrom, allowedLabels, formatNamed, examine, safeName, sniff,
    extensionOf,
};
