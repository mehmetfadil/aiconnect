// Keeps the Claude Code plugin's copy of the skills, integrations/claude-code/skills, the same as the skills
// folder. The plugin held a symlink to ../../skills, which Git for Windows checks out as a text file, so the
// plugin installed there with no skills. `node scripts/sync-plugin-skills.mjs` writes the copy; with `--check`
// it changes nothing and fails when the copy differs or is a link again, as continuous integration runs it.

import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'skills');
const copy = path.join(root, 'integrations', 'claude-code', 'skills');

const relative = (folder, entry) => path.relative(folder, path.join(entry.parentPath, entry.name))
  .split(path.sep).join('/');

// Every file under a folder, as paths relative to it with forward slashes, in a stable order, and every
// entry that is neither a file nor a folder, such as a link, which the plugin would not read as a file.
function entriesUnder(folder) {
  const entries = readdirSync(folder, { recursive: true, withFileTypes: true });
  return {
    files: entries.filter((entry) => entry.isFile()).map((entry) => relative(folder, entry)).sort(),
    others: entries.filter((entry) => !entry.isFile() && !entry.isDirectory()).map((entry) => relative(folder, entry)),
  };
}

// The copy must be a folder of its own: a link reads as the same files on Linux, yet it is the text file that
// left the plugin with no skills on Windows.
function copyProblem() {
  const stats = lstatSync(copy, { throwIfNoEntry: false });
  if (!stats) {
    return 'integrations/claude-code/skills is missing.';
  }
  return stats.isDirectory() ? null : 'integrations/claude-code/skills is a link or a file, not a folder.';
}

// The two folders hold the same blobs, which Git checks out with the same line endings, so their bytes match.
function differences() {
  const sourceEntries = entriesUnder(source);
  const copyEntries = entriesUnder(copy);
  const copyFiles = new Set(copyEntries.files);
  const found = [...sourceEntries.others, ...copyEntries.others].map((file) => `not a file: ${file}`);
  for (const file of sourceEntries.files) {
    if (!copyFiles.has(file)) {
      found.push(`missing: ${file}`);
    } else if (!readFileSync(path.join(source, file)).equals(readFileSync(path.join(copy, file)))) {
      found.push(`differs: ${file}`);
    }
    copyFiles.delete(file);
  }
  for (const file of copyFiles) {
    found.push(`extra: ${file}`);
  }
  return found;
}

if (!existsSync(source)) {
  console.error('The skills folder is missing.');
  process.exitCode = 1;
} else if (process.argv.includes('--check')) {
  const problem = copyProblem();
  const found = problem ? [] : differences();
  if (problem || found.length) {
    console.error(problem ?? 'integrations/claude-code/skills differs from skills.');
    for (const line of found) {
      console.error(`  ${line}`);
    }
    console.error('Run: npm run skills:sync');
    process.exitCode = 1;
  }
} else {
  rmSync(copy, { recursive: true, force: true });
  cpSync(source, copy, { recursive: true });
}
