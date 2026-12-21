// Offline secret/PII scan for this repository. Runs in the CI job and in scripts/check.sh.
//
//   deno run --allow-read scripts/check-secrets.mjs
//
// Rules are deliberately conservative: a 40-hex git commit hash is allowed (it is not a
// secret), a 44+ contiguous hex/base64url run is not. The deny-list values below are built
// from fragments so that this file never contains the literal value it is looking for.
//
// Exit 0 = clean. Exit 1 = findings on stderr, one per line as `path:line  RULE  preview`.

const SKIP_DIRS = new Set([".git", "vendor", "dist", "build", ".gradle", "node_modules", ".idea"]);
const SKIP_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".jar", ".aar", ".zip", ".ttf", ".otf", ".woff", ".woff2"]);

const ACCOUNT_ID = "2111" + "97"; // animelib.org user id, masked in repo docs
const CLIENT_IP = "179.254." + "163.215"; // observed in a ddg9 cookie echo, masked in repo docs

const RULES = [
  {
    name: "JWT-shaped token (three base64url segments)",
    re: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
  },
  {
    name: "base64url blob that looks like a signed token fragment",
    re: /\beyJ[A-Za-z0-9_-]{16,}/g,
  },
  {
    name: "private key block",
    re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g,
  },
  {
    name: "GitHub token",
    re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g,
  },
  {
    name: "Bearer with a literal credential",
    re: /Bearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}/g,
  },
  {
    name: "cookie/session value literal",
    re: /(?:mangalib_session|XSRF-TOKEN|x-xsrf-token)["']?\s*[:=]\s*["']?[A-Za-z0-9|.%_-]{20,}/gi,
  },
  {
    name: "long contiguous hex (>=44) — key material, not a commit hash",
    re: /\b[0-9a-fA-F]{44,}\b/g,
  },
  {
    name: "animelib account id (personal identifier, must stay masked)",
    literal: ACCOUNT_ID,
  },
  {
    name: "client IP from probe evidence (must stay masked)",
    literal: CLIENT_IP,
  },
];

const findings = [];

function* walk(dir, rel = "") {
  for (const entry of Deno.readDirSync(dir)) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(`${dir}/${entry.name}`, childRel);
    } else if (entry.isFile) {
      const dot = entry.name.lastIndexOf(".");
      const ext = dot >= 0 ? entry.name.slice(dot).toLowerCase() : "";
      if (SKIP_EXT.has(ext)) continue;
      yield childRel;
    }
  }
}

const ROOT = new URL("../", import.meta.url);
const rootPath = decodeURIComponent(ROOT.pathname);

let scanned = 0;
for (const rel of walk(rootPath)) {
  scanned += 1;
  let text;
  try {
    text = new TextDecoder().decode(Deno.readFileSync(`${rootPath}${rel}`));
  } catch {
    continue;
  }
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of RULES) {
      let hit = false;
      if (rule.literal) {
        hit = line.includes(rule.literal);
      } else {
        rule.re.lastIndex = 0;
        hit = rule.re.test(line);
      }
      if (hit) {
        findings.push(`${rel}:${i + 1}  ${rule.name}  ${line.trim().slice(0, 120)}`);
      }
    }
  }
}

if (findings.length === 0) {
  console.log(`secret scan: clean (${scanned} text files)`);
  Deno.exitCode = 0;
} else {
  console.error(`secret scan: ${findings.length} finding(s) in ${scanned} text files`);
  for (const f of findings) console.error(f);
  Deno.exitCode = 1;
}
