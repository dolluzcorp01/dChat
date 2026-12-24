// ============================================================================
//  THE VIEWER WATERMARK.
//
//  Faint, tiled, and carrying the name and id of WHOEVER IS LOOKING, and
//  nobody else. A screenshot of a conversation therefore says who took it.
//
//  SAY PLAINLY WHAT THIS IS WORTH. It stops nothing. A phone camera, a
//  second machine, the browser's own developer tools and a screen reader
//  all go straight through it. Its job is that a leak can be traced back to
//  the person who was looking at it, which is worth having and is not the
//  same thing as protection. Real capture blocking needs the operating
//  system and belongs to the desktop and mobile apps, which this build does
//  not include.
//
//  WHY AN SVG BACKGROUND AND NOT A HUNDRED DIVS. The message list scrolls
//  and can hold thousands of rows. A repeating background is drawn by the
//  browser's own tiling, costs one element, and cannot be scrolled away
//  from. A grid of absolutely positioned labels would be a hundred nodes
//  that have to be kept in step with the scroller.
//
//  IT IS NOT A SECRET AND IT IS NOT A DEFENCE. Anybody can remove it with
//  the developer tools in five seconds. That is fine: somebody who opens
//  the developer tools to strip a watermark has left careless behind and is
//  doing something deliberate, which is a different problem and one no
//  amount of CSS answers.
// ============================================================================

// What the tile says. Name first, because that is what a person reading a
// leaked screenshot sees; the id second, because that is what is unique.
// A client has no employee id, so their own id is used and marked as one.
export function watermarkText(viewer) {
    if (!viewer) return "";
    const name = String(viewer.name || "").trim();
    const id = viewer.kind === "client"
        ? (viewer.client_user_id ? `C-${viewer.client_user_id}` : "")
        : String(viewer.emp_id || "").trim();

    if (name && id) return `${name} - ${id}`;
    return name || id || "";
}

// The tile itself, as an SVG data URL.
//
// ONE LINE OF TEXT PER TILE, AND THE TILE IS SIZED TO FIT IT. It used to
// hold two, the second offset into the middle of the tile so the pattern did
// not line up into readable columns. That second line ran off the right-hand
// edge of a fixed 340px tile, and an SVG used as a background clips at its
// own viewport, so what actually appeared on screen was the start of the
// name and then nothing: "Pavithran V V - -", with the employee id cut off.
// A watermark whose whole job is to carry an id was dropping the id on every
// other line of the page.
//
// THE FIX IS MEASUREMENT, NOT A BIGGER GUESS. The tile is as wide as the
// text needs plus a margin, worked out from the character count, so a long
// name gets a wide tile and a short one does not get a sparse page. Nothing
// is placed where it can reach an edge.
//
// THE COLUMNS ARE BROKEN A DIFFERENT WAY. The rotation does it: at -24
// degrees a single line per tile does not read as a grid, and the tile being
// taller than one line of text leaves the diagonal clear of its neighbours.
//
// The text is XML-escaped rather than trusted: a name with an ampersand in
// it would otherwise break the SVG and leave no watermark at all, which is
// the one failure nobody would notice.
const escapeXml = (s) => String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

// Roughly how wide the text will be. 7.4px per character at 13px semibold in
// the app's own font, which is near enough for a margin: the point is that
// the tile is never narrower than the text, and being a little wide costs
// nothing but a slightly sparser pattern.
const WIDTH_PER_CHAR = 7.4;
const SIDE_MARGIN = 26;

export function watermarkTile(text, { opacity = 0.055 } = {}) {
    const safe = escapeXml(text);

    // Rotating by 24 degrees makes the line's bounding box wider and taller
    // than the line itself: cos and sin of the angle, which is why the tile
    // is not simply the text width.
    const line = Math.ceil(text.length * WIDTH_PER_CHAR);
    const width = Math.max(240, Math.ceil(line * 0.92) + SIDE_MARGIN * 2);
    const height = Math.max(120, Math.ceil(line * 0.42) + 56);

    // Placed from the left margin, on a baseline low enough that the text
    // rises into the tile as it rotates and never leaves the top.
    const x = SIDE_MARGIN;
    const y = Math.round(height * 0.74);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
        + `<g fill="#0D1B2A" fill-opacity="${opacity}" font-family="Inter, Segoe UI, sans-serif" font-size="13" font-weight="600">`
        + `<text x="${x}" y="${y}" transform="rotate(-24 ${x} ${y})">${safe}</text>`
        + `</g></svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

// The style the message area wears. Empty when there is nobody to name:
// a watermark that says nothing is worse than none, because it looks like
// the feature is working.
export function watermarkStyle(viewer) {
    const text = watermarkText(viewer);
    if (!text) return {};
    return { backgroundImage: watermarkTile(text) };
}
