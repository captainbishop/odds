import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const docs = [...new Set(execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
  cwd: root, encoding: "utf8",
}).split("\0"))].filter((name) => extname(name) === ".md" && existsSync(resolve(root, name)));

function anchors(file) {
  const headings = new Set();
  const counts = new Map();
  for (const [, heading] of readFileSync(file, "utf8").matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const seen = counts.get(slug) ?? 0;
    headings.add(seen ? slug + "-" + seen : slug);
    counts.set(slug, seen + 1);
  }
  return headings;
}

const stale = [];
for (const name of docs) {
  const file = resolve(root, name);
  const text = readFileSync(file, "utf8");
  const targets = [...text.matchAll(/\]\((<[^>]*>|[^\s)]+)\)|\b(?:href|src)="([^"]+)"/g)].map((match) => match[1] ?? match[2]);
  for (const target of targets) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
    const [path, hash] = target.replace(/^<|>$/g, "").split("#", 2).map(decodeURIComponent);
    let destination = path ? resolve(dirname(file), path) : file;
    if (!existsSync(destination)) {
      stale.push(name + ": " + target);
      continue;
    }
    if (hash && statSync(destination).isDirectory()) destination = resolve(destination, "README.md");
    if (hash && (!existsSync(destination) || (extname(destination) === ".md" && !anchors(destination).has(hash)))) {
      stale.push(name + ": " + target + " (" + relative(root, destination) + ")");
    }
  }
}
if (stale.length) {
  console.error(stale.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Verified local links and headings in " + docs.length + " Markdown files.");
}
