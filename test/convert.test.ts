import { test } from "node:test";
import assert from "node:assert/strict";
import { newReport, parseElement, normalizeInput, parseSite } from "../src/parser.js";
import { generateCss, generatePageTsx } from "../src/generator.js";
import { sanitizeHtml } from "../src/sanitize.js";

test("heading maps tag, text and responsive font size", () => {
  const r = newReport();
  const n = parseElement({ id: "a1", elType: "widget", widgetType: "heading", settings: {
    title: "Hi", header_size: "h1", typography_typography: "custom",
    typography_font_size: { size: 48, unit: "px" }, typography_font_size_mobile: { size: 28, unit: "px" } } }, r)!;
  assert.equal(n.props.tag, "h1");
  assert.equal(n.styles["font-size"], "48px");
  assert.equal(n.responsive.mobile?.["font-size"], "28px");
});

test("unsupported widgets are reported, not dropped silently", () => {
  const r = newReport();
  const n = parseElement({ id: "x", elType: "widget", widgetType: "slides" }, r)!;
  assert.equal(n.type, "unsupported");
  assert.equal(r.unsupported["slides"], 1);
});

test("unsafe URLs and scripts are neutralised", () => {
  assert.ok(!sanitizeHtml("<p>a</p><script>x()</script>").includes("script"));
  assert.ok(!sanitizeHtml('<a href="javascript:x()">a</a>').includes("javascript"));
  const n = parseElement({ id: "b", elType: "widget", widgetType: "button", settings: { text: "t", link: { url: "javascript:alert(1)" } } }, newReport())!;
  assert.equal(n.props.href, "#");
});

test("allowlist sanitizer blocks svg, iframe, entity-encoded javascript URLs and adds rel on _blank", () => {
  assert.equal(sanitizeHtml('<p>Hello <strong>world</strong><svg onload="alert(1)"><script>x</script></svg><iframe src="https://evil.test"></iframe></p>'), "<p>Hello <strong>world</strong></p>");
  assert.equal(sanitizeHtml('<a href="&#106;avascript:alert(1)">bad</a>'), "<a>bad</a>");
  assert.equal(sanitizeHtml('<a href="https://example.com" target="_blank">ok</a>'), '<a href="https://example.com" target="_blank" rel="noopener noreferrer">ok</a>');
  assert.equal(sanitizeHtml("<p>a<!-- secret -->b</p>"), "<p>ab</p>");
});

test("wrapper div is emitted when only responsive overrides exist", () => {
  const [page] = parseSite(normalizeInput([{
    id: "btn1", elType: "widget", widgetType: "button",
    settings: { text: "Go", align_mobile: "center" },
  }]));
  const tsx = generatePageTsx(page);
  const css = generateCss(page);
  assert.match(tsx, /className=\{s\.wbtn1\}/);
  assert.match(css, /@media \(max-width: 767px\)[\s\S]*\.wbtn1/);
});

test("bare array input becomes a home page; output has media queries", () => {
  const site = normalizeInput([{ id: "c", elType: "container", settings: { padding: { top: "10", right: "10", bottom: "10", left: "10", unit: "px" }, padding_mobile: { top: "5", right: "5", bottom: "5", left: "5", unit: "px" } }, elements: [] }]);
  const [page] = parseSite(site);
  assert.equal(page.slug, "home");
  assert.match(generateCss(page), /@media \(max-width: 767px\)/);
  assert.match(generatePageTsx(page), /export default function Page/);
});

test("generated TSX has balanced JSX expression braces for headings", () => {
  const [page] = parseSite(normalizeInput([{ id: "h", elType: "widget", widgetType: "heading", settings: { title: "T" } }]));
  assert.ok(!generatePageTsx(page).includes("{{{"));
});

test("settings encoded as [] (PHP empty array) do not crash", () => {
  const n = parseElement({ id: "e", elType: "container", settings: [] as any, elements: [] }, newReport());
  assert.equal(n?.type, "container");
});

test("an export with zero pages fails with a clear message", () => {
  assert.throws(() => normalizeInput({ format: "e2n/1", pages: [] }), /0 pages/);
});

import { faithfulLayout, splitBodyClasses } from "../src/faithful.js";
test("faithful layout: common body classes on <body>, stylesheets in order, unsafe hrefs dropped", () => {
  const pages = [
    { slug: "home", title: "H", html: "", bodyClasses: ["kit-6", "page-id-1"] },
    { slug: "a", title: "A", html: "", bodyClasses: ["kit-6", "page-id-2"] },
  ];
  assert.deepEqual(splitBodyClasses(pages).common, ["kit-6"]);
  const out = faithfulLayout({ pages, styles: [{ file: "wp/1.css" }, { href: "https://fonts.example.com/x" }, { href: "javascript:alert(1)" }] }, "T");
  assert.ok(out.indexOf("/wp/1.css") < out.indexOf("fonts.example.com"));
  assert.ok(!out.includes("javascript:"));
  assert.match(out, /className="kit-6"/);
});

import { runtimeFiles, faithfulLayout as layoutFn } from "../src/faithful.js";
test("faithful output ships the widget runtime and mounts it in the layout", () => {
  const files = runtimeFiles();
  const rt = files.get("lib/elementor-runtime.ts")!;
  assert.ok(rt.includes("initElementorRuntime"));
  assert.ok(rt.includes("initAtomicTabs") && rt.includes("e-tabs"));
  assert.ok(rt.includes("initVideoWidget") && rt.includes("initLightboxGlobal") && rt.includes("e-accordion-item"));
  assert.ok(files.get("components/ExactRuntime.tsx")!.startsWith('"use client"'));
  const out = layoutFn({ pages: [{ slug: "home", title: "H", html: "", bodyClasses: [] }], styles: [] }, "T");
  assert.ok(out.includes('import ExactRuntime from "../components/ExactRuntime"') && out.includes("<ExactRuntime />"));
});

import { generateRobotsTxt, generateSitemap } from "../src/project.js";
test("sitemap.xml and robots.txt generation validates siteUrl and deduplicates slugs", () => {
  assert.equal(generateSitemap(["home", "about"], "javascript:alert(1)"), null);
  const xml = generateSitemap(["home", "about", "about", "blog/post-1"], "https://example.com/sub");
  assert.ok(xml);
  assert.match(xml, /<loc>https:\/\/example\.com\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.com\/about\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.com\/blog\/post-1\/<\/loc>/);
  assert.equal(xml.match(/\/about\//g)?.length, 1);
  assert.match(generateRobotsTxt("https://example.com"), /Sitemap: https:\/\/example\.com\/sitemap\.xml/);
  assert.ok(!generateRobotsTxt().includes("Sitemap:"));
});

import { faithfulPageTsx } from "../src/faithful.js";
import { htmlToJsx } from "../src/html-to-jsx.js";
test("htmlToJsx converts HTML into real React JSX without dangerouslySetInnerHTML", () => {
  const jsx = htmlToJsx(
    `<div class="e-tabs-base" x-data="eTabs1" style="display: none; --e-color: #fff;" data-element_type="e-tabs" data-e-settings="{&quot;default-active-tab&quot;:&quot;t0&quot;}">` +
    `<button tabindex="0" hidden="true" inert onclick="evil()">Tab {1}</button>` +
    `<img src="/assets/a.png" srcset="/assets/a.png 1x" alt="hi">` +
    `<svg viewbox="0 0 10 10"><path fill-rule="evenodd" d="M0 0"></path></svg>` +
    `</div>`,
    2,
  );
  assert.match(jsx, /className="e-tabs-base"/);
  assert.match(jsx, /data-element_type="e-tabs"/);
  assert.match(jsx, /data-e-settings=\{"\{\\"default-active-tab\\":\\"t0\\"\}"\}/);
  assert.match(jsx, /style=\{\{ display: "none", "--e-color": "#fff" \}\}/);
  assert.match(jsx, /tabIndex=\{0\}/);
  assert.match(jsx, /hidden=\{true\}/);
  assert.match(jsx, /inert=\{true\}/);
  assert.match(jsx, /srcSet="\/assets\/a\.png 1x"/);
  assert.match(jsx, /viewBox="0 0 10 10"/);
  assert.match(jsx, /fillRule="evenodd"/);
  assert.match(jsx, /\{"Tab \{1\}"\}/);
  assert.ok(!jsx.includes("x-data") && !jsx.includes("onclick"));

  const tsx = faithfulPageTsx({ slug: "home", title: "Home", html: '<p class="hi">Hello</p>', bodyClasses: [] }, ["home"]);
  assert.ok(!tsx.includes("dangerouslySetInnerHTML") && !tsx.includes("content.html") && !tsx.includes("readFileSync"));
  assert.match(tsx, /<p className="hi">/);
});

import { extractSharedHeaderFooter, faithfulComponentTsx } from "../src/faithful.js";
test("extractSharedHeaderFooter moves matching header/footer into reusable components and layout", () => {
  const header = '<header id="site-header" class="site-header"><a href="/">Brand</a></header>';
  const footer = '<footer id="site-footer" class="site-footer"><p>© 2026</p></footer>';
  const res = extractSharedHeaderFooter([
    { slug: "home", title: "Home", html: `${header}<main><h1>Hi</h1></main>${footer}`, bodyClasses: [] },
    { slug: "about", title: "About", html: `${header}<main><h1>About</h1></main>${footer}`, bodyClasses: [] },
  ]);
  assert.ok(res.headerHtml && res.headerHtml.includes("Brand"));
  assert.ok(res.footerHtml && res.footerHtml.includes("© 2026"));
  assert.ok(!res.pages[0].html.includes("site-header") && !res.pages[0].html.includes("site-footer"));
  assert.ok(!res.pages[1].html.includes("site-header") && !res.pages[1].html.includes("site-footer"));

  const headerTsx = faithfulComponentTsx("Header", res.headerHtml!);
  assert.match(headerTsx, /export default function Header\(\)/);
  assert.match(headerTsx, /className="site-header"/);

  const layout = faithfulLayout({ pages: res.pages, styles: [], headerHtml: res.headerHtml, footerHtml: res.footerHtml }, "T");
  assert.match(layout, /import Header from "\.\.\/components\/Header";/);
  assert.match(layout, /import Footer from "\.\.\/components\/Footer";/);
  assert.match(layout, /<Header \/>/);
  assert.match(layout, /<Footer \/>/);
});
