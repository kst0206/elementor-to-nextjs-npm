# elementor-to-nextjs

Production-ready **Headless WordPress & Elementor → Next.js 15 (App Router)** converter and SDK.

Generates **pure React TSX components** (no `content.html`, no `dangerouslySetInnerHTML`), extracts shared `components/Header.tsx` and `components/Footer.tsx`, preserves exact Elementor & theme styling, generates dynamic **blog & Custom Post Type** routes, and ships typed SDK helpers for **live WordPress data, auth/RBAC sessions, forms, comments, and on-demand ISR revalidation** — keeping WordPress as the secure source of truth and database.

## Install

```bash
# From GitHub
npm install github:kst0206/elementor-to-nextjs-npm

# Or run directly
npx github:kst0206/elementor-to-nextjs-npm pull --help
```

## Quick Start (Recommended: Bridge Plugin Token)

1. Activate **Elementor to Next.js Exporter** in WordPress.
2. Copy the **Read-only Token** (`e2n_br_...`) from **WordPress Admin → Next.js Export → Settings → Developer Bridge API**.
3. Generate your Next.js 15 project:

```bash
npx github:kst0206/elementor-to-nextjs-npm pull \
  --url https://your-wordpress-site.com \
  --token e2n_br_your_token_here \
  --out ./my-nextjs-site
```

```bash
cd ./my-nextjs-site && npm install && npm run dev
```

### Key CLI Flags

| Flag | Purpose |
|---|---|
| `--url <url>` | WordPress site URL (or `WORDPRESS_URL` env var) |
| `--token <tok>` | Bridge API token `e2n_br_...` (or `E2N_BRIDGE_TOKEN`) |
| `--user` / `--app-password` | Alternative auth using WordPress Application Passwords |
| `--out <dir>` | Target Next.js project folder |
| `--merge` | **Non-destructive update** — preserves custom files, `.git/`, `.env`, `node_modules/` and cleans up stale generated routes via `.e2n-manifest.json` |
| `--ssr` | **SSR/ISR mode** — omits `output: "export"`, generates `app/api/revalidate/route.ts` and `.env.example` |
| `--max-pages <n>` | Maximum pages to pull (default: `50`) |

### Updating an Existing Converted Site Safely

```bash
npx github:kst0206/elementor-to-nextjs-npm pull \
  --url https://your-wordpress-site.com \
  --token e2n_br_your_token_here \
  --out ./my-nextjs-site \
  --merge --ssr
```

### Other Commands

```bash
# Check changes against Bridge manifest (dry-run)
elementor-to-nextjs sync --url https://your-site.com --token e2n_br_... --out ./site --check

# Convert an exported Elementor JSON file offline
elementor-to-nextjs path/to/elementor.json --out ./site
```

## Generated Project Structure

```text
my-nextjs-site/
├── app/
│   ├── layout.tsx               # Mounts <Header />, {children}, <Footer />, <ExactRuntime />
│   ├── page.tsx                 # Pure React TSX home page
│   ├── <slug>/page.tsx          # Pure React TSX pages
│   ├── blog/page.tsx & [slug]/  # Dynamic blog archive & detail routes
│   ├── <cpt>/page.tsx & [slug]/ # Dynamic Custom Post Type routes
│   └── api/revalidate/route.ts  # On-demand ISR endpoint (--ssr mode)
├── components/
│   ├── Header.tsx               # Extracted shared header (TSX)
│   ├── Footer.tsx               # Extracted shared footer (TSX)
│   └── ExactRuntime.tsx         # Interactive widget & menu runtime
├── lib/
│   ├── elementor-runtime.ts     # Tabs (classic/nested/atomic), accordions, carousels, video, lightbox, theme-agnostic mobile menus
│   └── wordpress.ts             # Exported JSON data helpers
├── data/                        # site.json, kit.json, menus.json, posts.json, types.json, taxonomies.json, cpt/*.json
├── public/
│   ├── wp/                      # Original stylesheets (.css)
│   ├── assets/                  # Copied images, icons, fonts
│   ├── sitemap.xml
│   └── robots.txt
└── .e2n-manifest.json           # Tracks generated files for safe --merge updates
```

## Runtime SDK (Live WordPress Backend)

### 1. Content & Custom Post Types (`elementor-to-nextjs/wp`)

```ts
import { createWpClient } from "elementor-to-nextjs/wp";

const wp = createWpClient({
  url: process.env.WORDPRESS_URL!,
  token: process.env.E2N_BRIDGE_TOKEN, // server-side only
  revalidate: 60,
});

const types = await wp.getPostTypes();
const posts = await wp.getPosts("post");
const portfolio = await wp.getPosts("portfolio");
const one = await wp.getPostBySlug("site-redesign", "portfolio");
const results = await wp.search("nextjs");
```

### 2. Auth, Sessions & User Roles (`elementor-to-nextjs/session`)

```ts
import {
  createWpAuthClient,
  buildSessionCookie,
  clearSessionCookie,
  hasRole,
  hasCapability,
} from "elementor-to-nextjs/session";

const auth = createWpAuthClient({ url: process.env.WORDPRESS_URL! });

const session = await auth.login(username, password);
const setCookie = buildSessionCookie(session.token); // HttpOnly, SameSite=Lax, Secure in prod

const user = await auth.getUserFromRequest(request);
if (hasRole(user, "administrator") || hasCapability(user, "edit_posts")) {
  // Allowed!
}
```

### 3. Forms, Comments & ISR Revalidation (`elementor-to-nextjs/forms`)

```ts
import { createWpFormsClient, triggerRevalidate } from "elementor-to-nextjs/forms";

const forms = createWpFormsClient({ url: process.env.WORDPRESS_URL! });
await forms.submitForm({ formId: "contact", fields: { name: "Ada", email: "ada@example.com" } });

const comments = await forms.getComments(42);
await forms.postComment({ postId: 42, authorName: "Ada", authorEmail: "ada@example.com", content: "Great!" });

await triggerRevalidate({
  appUrl: "https://your-nextjs-site.com",
  secret: process.env.E2N_REVALIDATE_SECRET!,
  paths: ["/", "/blog/"],
});
```

## Security Rules

- Keep `E2N_BRIDGE_TOKEN`, `WP_APP_PASSWORD`, and `E2N_REVALIDATE_SECRET` **server-side only** (never prefix with `NEXT_PUBLIC_`).
- Never expose raw MySQL credentials to Next.js — WordPress stays behind its authenticated REST APIs.

## Requirements

- Node.js `>= 18`
- WordPress `>= 6.0` with Elementor active

## License

MIT
