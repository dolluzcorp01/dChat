// Test environment setup.

// jest-dom adds matchers like toBeInTheDocument().
// https://github.com/testing-library/jest-dom
import "@testing-library/jest-dom";

// ---------------------------------------------------------------------------
// Polyfills for the jsdom that Create React App 5 pins.
//
// That jsdom predates TextEncoder and TextDecoder being on the global object,
// and React Router 7 uses them at import time. Without these, every test that
// touches a route fails before it runs, with an error that points at the
// import line and says nothing about jsdom.
//
// Node has had both for years, so this is a straight re-export, not a shim
// with its own behaviour to be wrong about. It applies to tests only and
// changes nothing that ships.
//
// This goes away when the project moves off react-scripts 5, which pins both
// jsdom and Jest. Nothing else depends on it.
// ---------------------------------------------------------------------------
const { TextEncoder, TextDecoder } = require("util");

if (typeof global.TextEncoder === "undefined") {
    global.TextEncoder = TextEncoder;
}
if (typeof global.TextDecoder === "undefined") {
    global.TextDecoder = TextDecoder;
}
