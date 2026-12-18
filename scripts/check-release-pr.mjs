#!/usr/bin/env node
/**
 * Checks that the checked-out tree is a prepared release (see CONTRIBUTING.md "Versions and
 * releases"). The Release workflow runs it on pull requests into main, so a release pull request
 * can't be merged before `npm run release` has been committed to it:
 *
 *   - CHANGELOG.md has a section for the version in package.json,
 *   - [Unreleased] is empty (its entries were moved under that version),
 *   - no tag vX.Y.Z exists yet (the version was raised since the last release).
 *
 *   node scripts/check-release-pr.mjs            # checks tags on origin
 *   node scripts/check-release-pr.mjs --no-tags  # skips the tag check (offline)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')).version;
const changelog = readFileSync(`${root}/CHANGELOG.md`, 'utf8').replace(/\r\n/g, '\n');
const problems = [];

const sections = changelog.split(/\n(?=## \[)/);
const unreleased = sections.find((s) => s.startsWith('## [Unreleased]'));
if (!sections.some((s) => s.startsWith(`## [${version}]`)))
  problems.push(`CHANGELOG.md has no "## [${version}]" section.`);
if (unreleased && unreleased.replace('## [Unreleased]', '').trim())
  problems.push('CHANGELOG.md still has entries under [Unreleased].');

if (!process.argv.includes('--no-tags')) {
  const tags = execFileSync('git', ['ls-remote', '--tags', 'origin', `refs/tags/v${version}`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (tags.trim()) problems.push(`Tag v${version} already exists: the version wasn't raised.`);
}

if (problems.length) {
  console.error(`Not a prepared release (package.json says ${version}):`);
  for (const p of problems) console.error(`  - ${p}`);
  console.error(
    'Run "npm run release" on development, commit "Release X.Y.Z" and push it to this pull request before merging.',
  );
  process.exit(1);
}
console.log(`Prepared release ${version}.`);
