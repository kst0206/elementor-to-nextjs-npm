import { normalizeInput, newReport, parseSite } from "./parser.js";
import { writeProject, generateSitemap, generateRobotsTxt, type ProjectExtras } from "./project.js";
import { htmlToJsx } from "./html-to-jsx.js";
import { syncFromWordPress, computeExportHash, type SyncOptions, type SyncResult } from "./sync.js";
import { pullSiteToNextjs, type PullOptions, type PullResult } from "./pull.js";
import { verifyWordPressAuth, type AuthOptions, type VerifiedAuth } from "./auth.js";
import {
  createWpClient,
  type WpClientConfig,
  type WpPostItem,
  type WpPostType,
  type WpTaxonomy,
  type WpTerm,
} from "./wp.js";
import {
  buildSessionCookie,
  clearSessionCookie,
  createWpAuthClient,
  hasAnyRole,
  hasCapability,
  hasRole,
  readCookieValue,
  type WpAuthClientConfig,
  type WpSession,
  type WpUser,
} from "./session.js";
import {
  createWpFormsClient,
  triggerRevalidate,
  type PostCommentInput,
  type SubmitFormInput,
  type WpComment,
} from "./forms.js";
import { verifyStaticOutput, type BrokenRef, type VerifyResult } from "./verify.js";
import type { Report, SiteInput } from "./types.js";

export {
  normalizeInput,
  newReport,
  parseSite,
  writeProject,
  generateSitemap,
  generateRobotsTxt,
  htmlToJsx,
  syncFromWordPress,
  computeExportHash,
  pullSiteToNextjs,
  verifyWordPressAuth,
  createWpClient,
  createWpAuthClient,
  hasRole,
  hasAnyRole,
  hasCapability,
  buildSessionCookie,
  clearSessionCookie,
  readCookieValue,
  createWpFormsClient,
  triggerRevalidate,
  verifyStaticOutput,
};
export type {
  Report,
  SiteInput,
  ProjectExtras,
  SyncOptions,
  SyncResult,
  PullOptions,
  PullResult,
  AuthOptions,
  VerifiedAuth,
  WpClientConfig,
  WpPostItem,
  WpPostType,
  WpTaxonomy,
  WpTerm,
  WpAuthClientConfig,
  WpSession,
  WpUser,
  PostCommentInput,
  SubmitFormInput,
  WpComment,
  BrokenRef,
  VerifyResult,
};
export type { FaithfulPage, FaithfulSite } from "./faithful.js";

/**
 * Converts a raw export into a Next.js project on disk. Pages listed in
 * `extras.faithful` are emitted as captured markup; the remaining pages go
 * through the clean Elementor-to-React conversion. Throws on invalid input.
 */
export async function convertToProject(raw: unknown, outDir: string, extras: ProjectExtras = {}) {
  const hasFaithful = !!extras.faithful?.pages.length;
  const taken = new Set(extras.faithful?.pages.map((p) => p.slug) ?? []);
  const rawObj = raw as any;
  const clean = Array.isArray(rawObj?.pages) ? rawObj.pages.filter((p: any) => !taken.has(p.slug)) : null;
  const site: SiteInput = hasFaithful && clean && clean.length === 0
    ? { kit: rawObj.kit, pages: [] }
    : normalizeInput(clean ? { ...rawObj, pages: clean } : raw);
  const report = newReport();
  const pages = parseSite(site, report);
  await writeProject(outDir, pages, site, extras);
  const all = [...pages.map((p) => ({ slug: p.slug, title: p.title })), ...(extras.faithful?.pages ?? []).map((p) => ({ slug: p.slug, title: p.title }))];
  return { report, pages: all };
}
