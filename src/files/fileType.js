// WHAT KIND OF FILE IS THIS, AND WHAT COLOUR IS IT.
//
// One table, used by the attachment inside a message and by the Files
// screen. Before this there were two copies of the same four-line
// function, which is two copies of a decision.
//
// The server has its own table, FORMATS in server/files/inspect.js, and
// that one is the authority: it says which files may be uploaded at all
// and checks the magic bytes. This table is only about how a file LOOKS,
// and it exists separately because Create React App will not import from
// outside src/.
//
// Two copies of a list drift. The test in fileType.test.js reads the
// server's table and fails if a format exists there with no appearance
// here, or an appearance here for a format the server does not accept, so
// adding a format to the server and forgetting the colour breaks the
// build rather than shipping a grey tile.
//
// THE COLOURS come from the F1 screens: the ones people already expect
// from every other file list they have used. Red for PDF, green for a
// spreadsheet, blue for a document. They are decoration and nothing is
// said by colour alone: the tile also carries the short name in text,
// which is what a screen reader and a colour-blind reader get.

const TONES = {
    pdf: "red",
    doc: "blue",
    sheet: "green",
    deck: "amber",
    image: "violet",
    text: "slate",
};

// key: exactly the keys of FORMATS on the server.
// short: what goes in the tile. Four characters at the outside, or it
//        stops being a glance.
// label: the sentence form, for a tooltip and for a screen reader.
const APPEARANCE = {
    pdf: { short: "PDF", label: "PDF document", tone: TONES.pdf },
    docx: { short: "DOC", label: "Word document", tone: TONES.doc },
    xlsx: { short: "XLS", label: "Excel workbook", tone: TONES.sheet },
    csv: { short: "CSV", label: "CSV spreadsheet", tone: TONES.sheet },
    pptx: { short: "PPT", label: "PowerPoint deck", tone: TONES.deck },
    png: { short: "PNG", label: "PNG image", tone: TONES.image },
    jpg: { short: "JPG", label: "JPEG image", tone: TONES.image },
    heic: { short: "HEIC", label: "iPhone photo", tone: TONES.image },
    webp: { short: "WEBP", label: "WebP image", tone: TONES.image },
    gif: { short: "GIF", label: "GIF image", tone: TONES.image },
    txt: { short: "TXT", label: "Text file", tone: TONES.text },
};

// The extensions each key answers to. The server knows the same thing;
// the test checks the two agree.
const BY_EXTENSION = {
    pdf: "pdf",
    docx: "docx", doc: "docx",
    xlsx: "xlsx", xls: "xlsx",
    csv: "csv",
    pptx: "pptx", ppt: "pptx",
    png: "png",
    jpg: "jpg", jpeg: "jpg",
    heic: "heic", heif: "heic",
    webp: "webp",
    gif: "gif",
    txt: "txt",
};

// A fallback when the server one day accepts something this table has not
// been told about, or when a name has no extension at all. Grey, and the
// short name is whatever the extension says, cut to four characters so a
// file called report.somethinglong does not stretch the row.
function unknown(name, mime) {
    const dot = String(name || "").lastIndexOf(".");
    const ext = dot >= 0 ? String(name).slice(dot + 1) : "";
    const fromMime = String(mime || "").split("/").pop();
    const short = (ext || fromMime || "file").toUpperCase().slice(0, 4);
    return { key: null, short, label: `${short} file`, tone: TONES.text };
}

export function fileType(name, mime) {
    const dot = String(name || "").lastIndexOf(".");
    const ext = dot >= 0 ? String(name).slice(dot + 1).toLowerCase() : "";
    const key = BY_EXTENSION[ext];
    if (!key) return unknown(name, mime);
    return { key, ...APPEARANCE[key] };
}

// Kept for the two meta lines that read "PDF - 2.1 MB". Same answer as
// the tile, so the row cannot say one thing twice over in two words.
export function typeLabel(name, mime) {
    return fileType(name, mime).short;
}

export const APPEARANCE_KEYS = Object.keys(APPEARANCE);
export const EXTENSION_KEYS = BY_EXTENSION;
