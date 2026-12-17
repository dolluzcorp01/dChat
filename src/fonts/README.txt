Fonts served from our own origin.

WHY THEY ARE HERE AND NOT LOADED FROM GOOGLE
Every other dApp loads its fonts from Google. dChat does not. A font request
carries the reader's address to a third party on every first load, and dChat
is built to be HIPAA ready, so the fewer outside parties in the page the
better. Self-hosting also lets the content security policy stay at 'self' for
styles and fonts instead of naming two Google origins.

WHAT IS HERE
  Poppins, weights 500, 600 and 700, static files, one per weight.
  Headings and anything short and bold.

  Inter, one variable file covering weights 400 to 700.
  Body text, labels, everything you actually read.

Google serves the same variable file for every Inter weight. Downloading
"four weights" gave four byte-identical copies, so there is one file here and
the @font-face rule declares the range 400 to 700. That is 400 KB saved.

Each font has latin and latin-ext. latin-ext is what makes an accented name
render correctly rather than falling back mid-word.

LICENCE
Both are SIL Open Font License 1.1, which requires the licence to travel with
the files. Poppins-OFL.txt and Inter-OFL.txt are those licences, unmodified.
Neither font has been modified.

UPDATING
Fetch the CSS from Google for the weights wanted, take the latin and latin-ext
blocks, download the woff2 they point at, and update the @font-face rules in
src/index.css. Keep the licences with them.
