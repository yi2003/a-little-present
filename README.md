# A Little Present 🎁

A **digital care package / present delivery site**, built in the style of
[alittleboxofgoodies.com](https://alittleboxofgoodies.com/).

Make a little box of goodies for someone you love — address a parcel label
(to / from), tuck in notes, photos, songs, videos, gift links, voice memos,
hand drawings, places, coupons and news articles — then get a shareable link.
The recipient opens a little parcel (tap it — it shakes!) and finds their
goodies scattered out to open one by one.

Zero dependencies. Node only (v18+).

## Run it

```bash
npm start          # or: node server.js
```

Then open **http://localhost:3010/**

- Build a package on `/`
- Every package gets a link like `/p/abc12345` — share that with your person
- `Preview` lets you see the recipient experience before sending

## What you can tuck inside

| Item        | What it is                                                       |
|-------------|------------------------------------------------------------------|
| Note        | a little message                                                 |
| Photo       | an image (resized to ≤640px, ≤5MB) with optional caption         |
| Song        | a Spotify / Apple Music / YouTube Music link (Spotify embeds)    |
| Video       | a YouTube / Vimeo link (embeds in the box)                       |
| Gift        | a gift-card / e-gift link with a note                            |
| Voice       | record a voice memo right in the browser                         |
| Drawing     | draw something on a little canvas                                |
| Location    | a place + maps link, with a note why it matters                  |
| Coupon      | "good for one free hug" style IOU                                |
| News        | an article link with a note                                      |

## How it works

- `server.js` — tiny Node HTTP server (no dependencies):
  - serves the static site (`/`, `/p/:id`, assets)
  - `POST /api/packages` — create a package, returns `{ id, url }`
  - `GET /api/packages/:id` — fetch a package
  - `POST /api/packages/:id/opened` — record when it was opened
  - `POST /api/upload` — store photos / voice / drawings (JSON base64 body)
- Packages and uploads are stored as plain files in `./data/`
  (git-ignored). Delete that folder to start fresh.
- The builder draft (your items + to/from) is kept in `localStorage`, so a
  refresh doesn't lose your work.

## Layout

```
server.js            the server + API
public/
  index.html         builder + recipient views + modals
  styles.css         kraft / receipt / stamp design system
  present.js         all client logic
  assets/            hand-made SVG art (label, stamps, icons, box…)
data/                created at runtime (packages + uploads)
```

## Notes

- The payment step from the original was intentionally left out — generating a
  link here is free. If you want paid packages, wire a payment provider into
  `POST /api/packages` (or add a checkout step before it).
- Branding ("A Little Present Co.") and footer credit can be swapped in
  `index.html` and the SVG stamps.

## Deploying to Vercel

The site is deployed as static files from `public/` (see `vercel.json`, which
rewrites `/p/:id` to `index.html`). Share links are self-contained:
`/p/share#d=...` carries the whole package (deflate + base64url) in the URL
fragment, so no database or file storage is needed. The client script is named
`present.js` because Vercel would treat a top-level `app.js` as a serverless
function. `npm start` still runs the local Node server as before.
