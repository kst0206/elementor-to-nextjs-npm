# elementor-to-nextjs

Convert **WordPress / Elementor** websites into standalone **Next.js 15 (App Router) + React 19** projects with **pure React TSX** components — **no WordPress plugin, no API token, and no MySQL credentials required**.

## Features

- **Zero-plugin `pull` mode** — pass any live WordPress/Elementor (or HTTP) URL and generate a complete Next.js project automatically.
- **Pure React TSX output** — compiles HTML into real JSX (`className`, `style={{ ... }}`, boolean/numeric props, camelCase SVG attributes). **No `content.html`, no `readFileSync`, no `dangerouslySetInnerHTML`.**
- **Exact visual parity** — copies stylesheets (`public/wp/`), images, `srcset`, and fonts (`public/assets/`) locally and keeps CSS order intact.
- **Interactive Elementor runtime** (zero jQuery) — classic, nested, and Elementor v4 **Atomic Tabs** (`e-tabs`), **Atomic Accordions** (`e-accordion-item`), toggles, counters, progress bars, alerts, image carousels (`swiper`), YouTube/Vimeo click-to-play video overlays, and image lightboxes.
- **Automatic SEO files** — generates `public/sitemap.xml` and `public/robots.txt`.
- **Optional Bridge Plugin `sync` mode** — reads full `_elementor_data`, templates, kit colors/fonts, and nav menus with SHA-256 hash change skipping.
- **Offline JSON `convert` mode** — converts exported Elementor JSON directly into React TSX + CSS Modules.

## Requirements

- Node.js `>= 18`

## Installation

### From Local Folder
```bash
npm install -D /Users/storetransform/Documents/kunal/experiment/elementor-to-nextjs-npm
```

### Once Published to npm
```bash
npm install -D elementor-to-nextjs
```

> **Tip:** Install as a `devDependency` (`-D`). This package is a **build-time generator CLI** — your generated Next.js app only ships `next`, `react`, `react-dom`, and `swiper`.

---

## Quick Start (Ownership Verification Required)

To prevent unauthorized cloning of third-party websites, `pull` **requires** ownership proof via either:

1. **Bridge Token** (`--token` / `E2N_BRIDGE_TOKEN`) from **WP Admin → Next.js Export → Settings → Developer Bridge API**, **or**
2. **WordPress Application Password** (`--user` + `--app-password` / `WP_USER` + `WP_APP_PASSWORD`) from **WP Admin → Users → Profile → Application Passwords**.

### Option 1 — Using Bridge Token (Full Site: Pages, Posts, Menus, Kit, Theme CSS)
```bash
npx elementor-to-nextjs pull \
  --url https://your-wordpress-site.com \
  --token e2n_br_your_token_here \
  --out ./my-nextjs-site

cd my-nextjs-site
npm install
npm run dev
```

### Option 2 — Using WordPress Application Password (No WP Plugin Needed!)
```bash
npx elementor-to-nextjs pull \
  --url https://your-wordpress-site.com \
  --user admin \
  --app-password "xxxx xxxx xxxx xxxx" \
  --out ./my-nextjs-site
```

Open `http://localhost:3000`.

### Generated Project Includes
- `app/page.tsx` & `app/<slug>/page.tsx` — pure React TSX (header, footer, content)
- `public/wp/` & `public/assets/` — theme + Elementor CSS, images, fonts
- `data/site.json`, `data/kit.json`, `data/menus.json`, `data/posts.json` + `lib/wordpress.ts` helper
- `public/sitemap.xml` & `public/robots.txt`
- `components/ExactRuntime.tsx` & `lib/elementor-runtime.ts`

### How Pages Are Discovered
`pull` automatically discovers pages in this order:
1. WordPress public REST API (`/wp-json/wp/v2/pages`) — works out of the box with no plugin
2. `sitemap_index.xml` / `wp-sitemap.xml` / `sitemap.xml`
3. Same-origin HTML link crawling (up to `--max-pages`, default `50`)

### Options
| Flag | Default | Description |
|---|---|---|
| `--url <site-url>` | `SITE_URL` / `WORDPRESS_URL` | Source website URL |
| `--out <dir>` | `./output/pulled-site` | Target folder for the generated Next.js project |
| `--max-pages <n>` | `50` | Maximum number of pages to discover and convert |
| `--no-private` | off | Block fetching `localhost`, `.local`, and private IPs |

> **Important:** Always point `--out` to a **separate/empty folder** (like `./my-nextjs-site` or `./wp-site`). Do **not** use `--out .` on an existing project, because `writeProject()` clears the target folder before writing.

---

## Alternative Modes

### 1. With the WordPress Bridge Plugin (`sync`)
For full structured `_elementor_data`, Elementor Library templates, active kit colors/fonts, and WordPress nav menus (zero DB credentials):

```bash
npx elementor-to-nextjs sync \
  --url https://your-wordpress-site.com \
  --token e2n_br_your_token_here \
  --out ./my-nextjs-site
```

Check for changes without rewriting files:
```bash
npx elementor-to-nextjs sync \
  --url https://your-wordpress-site.com \
  --token e2n_br_your_token_here \
  --out ./my-nextjs-site \
  --check
```

Supports `WORDPRESS_URL` and `E2N_BRIDGE_TOKEN` environment variables.

### 2. Offline Elementor JSON Export (`convert`)
```bash
npx elementor-to-nextjs path/to/elementor.json --out ./my-nextjs-site
```

---

## Generated Project Structure (`pull`)

```text
my-nextjs-site/
├── package.json              # next, react, react-dom, swiper
├── tsconfig.json
├── next.config.mjs           # output: "export", trailingSlash: true
├── conversion-report.json    # widgets found and warnings
├── app/
│   ├── layout.tsx            # stylesheets, common body classes, <ExactRuntime />
│   ├── page.tsx              # Home page (pure React TSX, includes header/footer)
│   └── <slug>/
│       └── page.tsx          # One route per discovered page
├── components/
│   └── ExactRuntime.tsx      # Client runtime activator
├── lib/
│   └── elementor-runtime.ts  # Vanilla-TS widget handlers
└── public/
    ├── wp/                   # Captured CSS stylesheets in document order
    ├── assets/               # Local images, fonts, and icons
    ├── sitemap.xml
    └── robots.txt
```

---

## Programmatic API

```ts
import {
  pullSiteToNextjs,
  syncFromWordPress,
  convertToProject,
  htmlToJsx,
} from "elementor-to-nextjs";

// 1. Pull a live site (no WP plugin needed)
const pulled = await pullSiteToNextjs({
  url: "https://your-wordpress-site.com",
  outDir: "./my-nextjs-site",
  maxPages: 50,
});
console.log(pulled.pages);

// 2. Sync via Bridge Plugin REST API
const synced = await syncFromWordPress({
  url: process.env.WORDPRESS_URL!,
  token: process.env.E2N_BRIDGE_TOKEN!,
  outDir: "./my-nextjs-site",
});

// 3. Convert an HTML snippet to React JSX
const jsx = htmlToJsx('<div class="hero"><h1>Hello</h1></div>');
```

---

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Current Limitations

- **Header & footer** are included inside each generated `page.tsx` in `pull` mode (not yet extracted into shared `components/Header.tsx` / `components/Footer.tsx`).
- **Existing project merge mode** (`--out .`) is not implemented yet — use a separate output folder.
- **Forms** and backend-dependent Elementor Pro widgets (`login`, `search-form`, `woocommerce`, `popup`, etc.) remain static unless connected to a backend adapter.

## License

MIT
