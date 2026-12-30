# Step-by-Step Guide: Using `elementor-to-nextjs`

Follow these steps to convert **your own** WordPress / Elementor website into a standalone **Next.js 15 (App Router) + React 19** project with pure React TSX components.

---

## Step 1 — Prerequisites

- **Node.js `>= 18`** installed (`node -v`)
- Your WordPress site is running and accessible (e.g., `http://elementor-to-nextjs.local` or `https://your-site.com`)
- Ownership credentials — choose **one** of the two methods in Step 2

---

## Step 2 — Get Your Auth Credentials (Required)

To prevent unauthorized cloning of third-party websites, `pull` requires proof that you own or administer the WordPress site.

### Method A: Bridge Token (Recommended — Exports Pages, Posts, Menus, Kit & Theme CSS)
1. Install and activate **Elementor to Next.js Exporter** in WordPress.
2. Go to **WordPress Admin → Next.js Export → Settings → Developer Bridge API**.
3. Copy the **Read-only Token** (`e2n_br_...`).

### Method B: WordPress Application Password (No WP Plugin Required)
1. Go to **WordPress Admin → Users → Profile**.
2. Scroll to **Application Passwords**.
3. Enter a name (e.g. `nextjs-export`) and click **Add New Application Password**.
4. Copy the generated password (`xxxx xxxx xxxx xxxx`) and note your WordPress username.

*(Note: your WordPress user must have **Editor** or **Administrator** role.)*

---

## Step 3 — Run the Converter

Go to the package folder:

```bash
cd /Users/storetransform/Documents/kunal/experiment/elementor-to-nextjs-npm
```

### Using Method A (Bridge Token):
```bash
node dist/cli.js pull \
  --url http://elementor-to-nextjs.local \
  --token "e2n_br_your_token_here" \
  --out ../my-nextjs-site
```

### Using Method B (WordPress Application Password):
```bash
node dist/cli.js pull \
  --url http://elementor-to-nextjs.local \
  --user your_wp_username \
  --app-password "xxxx xxxx xxxx xxxx" \
  --out ../my-nextjs-site
```

### Or Using Environment Variables (Best for CI / Vercel / `.env`):
```bash
export WORDPRESS_URL="http://elementor-to-nextjs.local"
export E2N_BRIDGE_TOKEN="e2n_br_your_token_here"
# OR:
# export WP_USER="your_wp_username"
# export WP_APP_PASSWORD="xxxx xxxx xxxx xxxx"

node dist/cli.js pull --out ../my-nextjs-site
```

> **Important:** Always pass a **separate/empty output folder** (like `../my-nextjs-site`). Do **not** point `--out .` at an existing project folder, because the generator clears the target folder before writing.

---

## Step 4 — Install & Run Your Generated Next.js Project

```bash
cd ../my-nextjs-site
npm install
npm run dev
```

Open **`http://localhost:3000`** in your browser.

To create a production static build (outputs to `./out/`):

```bash
npm run build
```

---

## Step 5 — What Gets Generated

```text
my-nextjs-site/
├── package.json              # next, react, react-dom, swiper
├── tsconfig.json
├── next.config.mjs           # output: "export", trailingSlash: true
├── conversion-report.json    # widgets found and warnings
├── app/
│   ├── layout.tsx            # stylesheets, common body classes, <ExactRuntime />
│   ├── page.tsx              # Home page (pure React TSX, header + footer)
│   └── <slug>/
│       └── page.tsx          # One route per WordPress page
├── components/
│   └── ExactRuntime.tsx      # Activates interactive Elementor widgets
├── lib/
│   ├── elementor-runtime.ts  # Tabs, accordions, carousels, counters, video, lightbox
│   └── wordpress.ts          # Typed helper for site, kit, menus, and posts data
├── data/
│   ├── site.json             # Site metadata
│   ├── kit.json              # Elementor global colors & fonts (Bridge Token mode)
│   ├── menus.json            # WordPress nav menus (Bridge Token mode)
│   └── posts.json            # Blog posts from /wp-json/wp/v2/posts
└── public/
    ├── wp/                   # Theme & Elementor CSS stylesheets
    ├── assets/               # Local images, fonts, and icons
    ├── sitemap.xml
    └── robots.txt
```

---

## Step 6 — Updating After WordPress Changes

Whenever you edit pages or add new pages in WordPress, just re-run Step 3 with the same `--out` folder:

```bash
cd /Users/storetransform/Documents/kunal/experiment/elementor-to-nextjs-npm
node dist/cli.js pull --url http://elementor-to-nextjs.local --token "e2n_br_your_token_here" --out ../my-nextjs-site
```

Then restart or rebuild `../my-nextjs-site`.

---

## Step 7 — Install Inside Another Project (Optional)

If you want the CLI installed as a `devDependency` inside a project:

```bash
cd /path/to/your-project
npm install -D /Users/storetransform/Documents/kunal/experiment/elementor-to-nextjs-npm
npx elementor-to-nextjs pull --url http://elementor-to-nextjs.local --token "e2n_br_..." --out ./wp-site
```

---

## Optional Commands

### Check for Changes Without Writing Files (Bridge Token Only)
```bash
node dist/cli.js sync \
  --url http://elementor-to-nextjs.local \
  --token "e2n_br_your_token_here" \
  --out ../my-nextjs-site \
  --check
```

### Convert an Offline Elementor JSON File
```bash
node dist/cli.js samples/landing.json --out ../sample-site
```

### CLI Flags Reference
| Flag | Default | Description |
|---|---|---|
| `--url <wp-url>` | `SITE_URL` / `WORDPRESS_URL` | WordPress site URL |
| `--token <e2n_br_...>` | `E2N_BRIDGE_TOKEN` | Bridge Plugin read-only token |
| `--user <wp-user>` | `WP_USER` | WordPress username (App Password auth) |
| `--app-password <pw>` | `WP_APP_PASSWORD` | WordPress Application Password |
| `--out <dir>` | `./output/pulled-site` | Output directory |
| `--max-pages <n>` | `50` | Max pages to discover and convert |
| `--no-private` | off | Block `localhost`, `.local`, and private IPs |

---

## Troubleshooting

- **`Authorization required`** — Pass either `--token` (Bridge token) or both `--user` and `--app-password`.
- **`Ownership verification failed: invalid Bridge token`** — Re-copy the token from **WP Admin → Next.js Export → Settings → Developer Bridge API**.
- **`No HTML pages could be discovered`** — Confirm your WordPress pages are **Published** and that your site is running.
- **Changes to this package** — After editing `src/`, run `npm run build && npm test` inside `/Users/storetransform/Documents/kunal/experiment/elementor-to-nextjs-npm`.
