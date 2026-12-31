#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeInput, newReport, parseSite } from "./parser.js";
import { writeProject } from "./project.js";
import { syncFromWordPress } from "./sync.js";
import { pullSiteToNextjs } from "./pull.js";
import { verifyStaticOutput } from "./verify.js";

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "verify") {
    const out = flagValue(args, "--out") ?? "./out";
    const res = await verifyStaticOutput(path.resolve(out));
    console.log(`Checked ${res.pagesChecked} page(s), ${res.assetsChecked} asset ref(s) in ${path.resolve(out)}`);
    if (res.brokenRefs.length) {
      console.error(`Found ${res.brokenRefs.length} broken asset reference(s):`);
      res.brokenRefs.forEach((b) => console.error(`  - ${b.file}: ${b.ref}`));
      process.exit(1);
    }
    res.warnings.forEach((w) => console.log("  ! " + w));
    return;
  }

  if (args[0] === "pull") {
    const url = flagValue(args, "--url") ?? process.env.SITE_URL ?? process.env.WORDPRESS_URL ?? "";
    const token = flagValue(args, "--token") ?? process.env.E2N_BRIDGE_TOKEN ?? "";
    const wpUser = flagValue(args, "--user") ?? process.env.WP_USER ?? "";
    const wpAppPassword = flagValue(args, "--app-password") ?? process.env.WP_APP_PASSWORD ?? "";
    const out = flagValue(args, "--out") ?? "./output/pulled-site";
    const maxPages = Number(flagValue(args, "--max-pages") ?? 50) || 50;
    const allowPrivate = !args.includes("--no-private");
    const merge = args.includes("--merge");
    const ssr = args.includes("--ssr");
    if (!url) {
      console.error("Usage:");
      console.error("  elementor-to-nextjs pull --url <wp-url> --token <e2n_br_...> [--out <dir>] [--merge] [--ssr]");
      console.error("  elementor-to-nextjs pull --url <wp-url> --user <wp-user> --app-password <password> [--out <dir>] [--merge] [--ssr]");
      process.exit(1);
    }
    const res = await pullSiteToNextjs({ url, token, wpUser, wpAppPassword, outDir: out, maxPages, allowPrivate, merge, ssr });
    console.log(`Pulled ${res.pages.length} page(s), ${res.postsCount} post(s), ${res.menusCount} menu(s) from ${res.origin}`);
    console.log(`Auth: ${res.authMethod} | Discovery: ${res.discovery} | Mode: ${ssr ? "SSR/ISR" : "static"}${merge ? " (merge)" : ""} | Output: ${path.resolve(out)}`);
    res.pages.forEach((p) => console.log(`  - /${p.slug === "home" ? "" : p.slug} (${p.title})`));
    if (res.failed.length) console.log(`Skipped ${res.failed.length} page(s).`);
    res.warnings.forEach((w) => console.log("  ! " + w));
    console.log(`\nNext: cd ${out} && npm install && npm run dev`);
    return;
  }

  if (args[0] === "sync") {
    const url = flagValue(args, "--url") ?? process.env.WORDPRESS_URL ?? "";
    const token = flagValue(args, "--token") ?? process.env.E2N_BRIDGE_TOKEN ?? "";
    const out = flagValue(args, "--out") ?? "./output/synced-site";
    const checkOnly = args.includes("--check");
    if (!url || !token) {
      console.error("Usage: sync --url <wp-url> --token <bridge-token> [--out <dir>] [--check]");
      console.error("   or set WORDPRESS_URL and E2N_BRIDGE_TOKEN in your environment.");
      process.exit(1);
    }
    const res = await syncFromWordPress({ url, token, outDir: out, checkOnly });
    if (res.skipped) {
      console.log(`Up to date (${res.pages} page(s), no changes).`);
    } else if (checkOnly) {
      console.log(`Changes detected in ${res.changedPages.length} page(s): ${res.changedPages.join(", ")}`);
    } else {
      console.log(`Synced ${res.pages} page(s) into ${path.resolve(out)}`);
      if (res.changedPages.length) console.log(`Changed: ${res.changedPages.join(", ")}`);
      if (res.report?.warnings.length) res.report.warnings.forEach((w) => console.log("  ! " + w));
    }
    return;
  }

  const input = args.find((a) => !a.startsWith("--"));
  const out = flagValue(args, "--out") ?? "./output/site";
  if (!input) {
    console.error("Usage:");
    console.error("  elementor-to-nextjs pull --url <wp-url> (--token <e2n_br_...> | --user <u> --app-password <p>) [--out <dir>]");
    console.error("  elementor-to-nextjs sync --url <wp-url> --token <bridge-token> [--out <dir>] [--check]");
    console.error("  elementor-to-nextjs <elementor.json> [--out <dir>]");
    process.exit(1);
  }
  const site = normalizeInput(JSON.parse(await readFile(input, "utf8")));
  const report = newReport();
  const pages = parseSite(site, report);
  const outDir = path.resolve(out);
  await writeProject(outDir, pages, site);
  await writeFile(path.join(outDir, "conversion-report.json"), JSON.stringify(report, null, 2) + "\n");

  console.log(`Generated ${pages.length} page(s) in ${outDir}`);
  console.log("Supported:  ", report.supported);
  if (Object.keys(report.unsupported).length) console.log("Unsupported:", report.unsupported);
  report.warnings.forEach((w) => console.log("  ! " + w));
  console.log(`\nNext: cd ${out} && npm install && npm run dev`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
