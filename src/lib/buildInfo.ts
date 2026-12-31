/**
 * Which build is running. Two bundles can share a version number (a build
 * from another worktree, a hotfix branch), so the git short hash the bundle
 * was compiled from — with a `+` when the tree was dirty — travels with the
 * version everywhere a user reports from: About, the debug panel, the print
 * diagnostics report and the error log.
 */

/** Git short hash of the tree the bundle was built from, '' without git. */
export const APP_BUILD: string = typeof __APP_BUILD__ !== 'undefined' ? __APP_BUILD__ : '';

export function appVersionLabel(): string {
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
  return APP_BUILD ? `${version} (${APP_BUILD})` : version;
}
