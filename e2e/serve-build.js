// Serves the production build, for the smoke suite.
//
// WHY NOT THE DEV SERVER. react-scripts start ships an unminified bundle
// with hot reload attached and recompiles while the suite drives it. The
// built app is the thing that goes to the server, it loads in a fraction
// of the time, and a test that passes against it has tested what people
// will actually run.
//
// IT NEVER TAKES 3000 OR 4015. Those two are the developer's own and are
// already running. This answers on its own port and nothing else uses it.
//
// Static files, and index.html for anything that is not one: a single
// page app owns its own routes, so /chats must be answered by the page
// and not by a 404.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "build");
const PORT = Number(process.env.SMOKE_BUILD_PORT || 3100);

const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
};

if (!fs.existsSync(path.join(ROOT, "index.html"))) {
    console.error("There is no build to serve. Run npm run build first.");
    process.exit(1);
}

http.createServer((req, res) => {
    const asked = decodeURIComponent(String(req.url || "/").split("?")[0]);

    // Nothing outside the build folder, whatever the path says.
    const wanted = path.normalize(path.join(ROOT, asked));
    const inside = wanted === ROOT || wanted.startsWith(ROOT + path.sep);

    let file = inside && fs.existsSync(wanted) && fs.statSync(wanted).isFile()
        ? wanted
        : path.join(ROOT, "index.html");

    const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
}).listen(PORT, () => {
    console.log(`the built dChat is on http://localhost:${PORT}`);
});
