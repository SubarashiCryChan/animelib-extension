// Deterministic, offline source-level regression guard for Animelib video URL construction
// and related spec-#5 regressions (ANIMELIB.md §10.5, §7.3, §6.2; GAPS rows 5/16/19/29/37).
// No network, no sleep, no timers.
//
// Runner: deno run --allow-read tools/url_guard.mjs
// (Node is not required and not referenced.)
//
// Exit 0 only if every case passes; exit 1 if any case fails.

const WORKSPACE = new URL("../", import.meta.url);
// Source under test. Default: this repo's own module, at the same relative path as
// upstream. Pass a path as argv[0] to point the guard at another checkout, e.g.
//   deno run --allow-read tools/url_guard.mjs vendor/anime-extensions/src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt
const SRC_REL = Deno.args[0] ?? "src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt";
const ANIMELIB_URL = new URL(SRC_REL, WORKSPACE);
const ANIMELIB_PATH = decodeURIComponent(ANIMELIB_URL.pathname);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function utf8(text) {
  return encoder.encode(text);
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function includesBytes(haystack, needle) {
  if (needle.length === 0) return true;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

const HREF =
  "/uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4";
const VIDEO1_BASE = "https://video1.cdnlibs.org";
const API_BASE = "https://api.cdnlibs.org";
const OTHER_BASE = "https://other.example.org";
const VIDEO1_HOST = "video1.cdnlibs.org";

// ANIMELIB.md §2.1 / §10.5 required literal bytes, including both quotes:
// 22 2F 2E 25 44 30 25 42 30 73 22 == "/.%D0%B0s"
const REQUIRED_CONSTANT_BYTES = new Uint8Array([
  0x22, 0x2f, 0x2e, 0x25, 0x44, 0x30, 0x25, 0x42, 0x30, 0x73, 0x22,
]);
const REQUIRED_ZONE = "/.%D0%B0s";

// ANIMELIB.md §7.3 [П] byte-exact expectations.
const EXPECTED_VIDEO1_URL = `${VIDEO1_BASE}${REQUIRED_ZONE}//uploads/converted_videos/anime/26682/players/185016/ac58bf01-de97-4ed8-8f74-a77334cbbe8c_360.mp4`;
const EXPECTED_API_URL = `${API_BASE}${HREF}`;
const EXPECTED_OTHER_URL = `${OTHER_BASE}${HREF}`;
const EXPECTED_PROTOCOL_RELATIVE_URL = `https://${HREF.slice(1)}`;

const results = [];

function record(id, name, pass, details, lineInfo = "") {
  results.push({ id, name, pass, details, lineInfo });
}

function exactCheck(id, name, actual, expected, details = [], lineInfo = "") {
  const pass =
    typeof actual === "string" &&
    typeof expected === "string" &&
    bytesEqual(utf8(actual), utf8(expected));
  const lines = [];
  lines.push(pass ? actual : `actual  =${JSON.stringify(actual)}`);
  if (!pass) lines.push(`expected=${JSON.stringify(expected)}`);
  for (const d of details) lines.push(d);
  record(id, name, pass, lines.join("\n       "), lineInfo);
}

// ---------------------------------------------------------------------------
// Simulation of keiyoushi.utils.UrlUtils.fixUrl (core/.../UrlUtils.kt:5-46)
// and the new pure Animelib helpers (Animelib.kt:911-938).
// ---------------------------------------------------------------------------

function stripGluedOrigin(url) {
  // ^https?://[^/?#]*(?=https?://)
  return url.replace(/^https?:\/\/[^/?#]*(?=https?:\/\/)/, "");
}

function fixUrlOne(url) {
  if (url.length === 0) return null;
  if (url.startsWith('{"')) return url;
  if (url.startsWith("http")) return stripGluedOrigin(url);
  if (url.startsWith("//")) return "https:" + url;
  return url.replace(/^.*(?=https?:\/\/)/, "");
}

function fixUrlTwo(url, baseUrl) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(base.protocol)) return null;
  if (url.length === 0) return null;
  if (url.startsWith('{"')) return url;
  if (url.startsWith("http")) return stripGluedOrigin(url);
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("/")) {
    // baseHttpUrl.newBuilder().encodedPath("/").build().toString()
    //   .substringBeforeLast("/") + url
    // == scheme://authority + url, concatenated WITHOUT normalization.
    return base.origin + url;
  }
  // Relative path: baseHttpUrl.newBuilder().removePathSegment(pathSize-1)
  //   .addPathSegment("").query(null).fragment(null).build().toString() + url
  const segments = base.pathname.split("/").slice(1);
  segments.pop();
  segments.push("");
  return base.origin + "/" + segments.join("/") + url;
}

function normalizeAnimelibVideoServer(serverUrl) {
  const trimmed = serverUrl.trim();
  if (trimmed.length === 0) return null;
  const fixed = fixUrlOne(trimmed);
  if (fixed === null) return null;
  let withScheme;
  if (/^http:\/\//i.test(fixed) || /^https:\/\//i.test(fixed)) {
    withScheme = fixed;
  } else if (fixed.includes("://")) {
    return null;
  } else {
    withScheme = "https://" + fixed;
  }
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(parsed.protocol)) return null;
  if (!parsed.hostname || parsed.hostname.trim().length === 0) return null;
  return parsed.toString().replace(/\/+$/, "");
}

let sourceZone = null;
let parsedConcat = { ok: false, raw: null, error: "concatenation shape changed, update guard" };

const CONCAT_SHAPE_ERROR = "concatenation shape changed, update guard";

function evaluateConcat(parsed, zone, href) {
  if (!parsed.ok) return { ok: false, error: CONCAT_SHAPE_ERROR };
  let out = "";
  for (const token of parsed.tokens) {
    if (token.type === "plus") {
      continue;
    } else if (token.type === "string") {
      out += token.value;
    } else if (token.type === "ident") {
      if (token.value === "VIDEO_PATH_ZONE" || token.value === "Animelib.VIDEO_PATH_ZONE") {
        if (zone === null) {
          return { ok: false, error: `${CONCAT_SHAPE_ERROR} (REAL_ZONE unavailable)` };
        }
        out += zone;
      } else if (token.value === "href") {
        out += href;
      } else {
        return { ok: false, error: CONCAT_SHAPE_ERROR };
      }
    } else {
      return { ok: false, error: CONCAT_SHAPE_ERROR };
    }
  }
  return { ok: true, value: out };
}

function buildAnimelibVideoUrl(serverUrl, href) {
  const diag = {};
  const server = normalizeAnimelibVideoServer(serverUrl);
  diag.serverUrl = serverUrl;
  diag.server = server;
  if (server === null) return { value: null, diag };
  const bareUrl = fixUrlTwo(href, server);
  diag.bareUrl = bareUrl;
  if (bareUrl === null) return { value: null, diag };
  let parsedBare;
  try {
    parsedBare = new URL(bareUrl);
  } catch {
    return { value: null, diag };
  }
  const host = parsedBare.hostname;
  diag.host = host;
  const relativePath = href.startsWith("/") && !href.startsWith("//");
  diag.relativePath = relativePath;
  if (host === VIDEO1_HOST && relativePath) {
    diag.zone = sourceZone;
    diag.href = href;
    diag.concatExpr = parsedConcat.raw;
    const evalRes = evaluateConcat(parsedConcat, sourceZone, href);
    if (!evalRes.ok) {
      diag.shapeError = evalRes.error;
      diag.result = null;
      return { value: null, diag };
    }
    const zonePlusHref = evalRes.value;
    diag.zonePlusHref = zonePlusHref;
    diag.origin = server;
    diag.concatenation = server + zonePlusHref;
    diag.result = fixUrlTwo(zonePlusHref, server);
    return { value: diag.result, diag };
  }
  diag.result = bareUrl;
  return { value: bareUrl, diag };
}

function formatDiag(diag) {
  const keys = [
    "server",
    "host",
    "relativePath",
    "bareUrl",
    "zone",
    "href",
    "concatExpr",
    "zonePlusHref",
    "origin",
    "concatenation",
    "shapeError",
    "result",
  ];
  const parts = [];
  for (const k of keys) {
    if (diag[k] !== undefined) parts.push(`${k}=${JSON.stringify(diag[k])}`);
  }
  return "diag: " + parts.join(" ");
}

// ---------------------------------------------------------------------------
// Source scanning helpers
// ---------------------------------------------------------------------------

function splitRawLines(bytes) {
  const lines = [];
  let start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i === bytes.length || bytes[i] === 0x0a) {
      lines.push(bytes.subarray(start, i));
      start = i + 1;
    }
  }
  // Drop the empty element after a trailing newline.
  if (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
  return lines;
}

function diagnoseConstantLine(lineText) {
  const m = lineText.match(/VIDEO_PATH_ZONE\s*=\s*"([^"]*)"/);
  const literal = m ? m[1] : null;
  if (literal === null) {
    return "VIDEO_PATH_ZONE declaration with a string literal was not found";
  }
  const literalBytes = utf8(literal);
  const decoded = [];
  for (let i = 0; i < literal.length; ) {
    if (literal[i] === "%" && i + 2 < literal.length) {
      const hex = literal.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        decoded.push(parseInt(hex, 16));
        i += 3;
        continue;
      }
    }
    const ch = literal.codePointAt(i);
    const cpLen = ch > 0xffff ? 2 : 1;
    for (const byte of utf8(literal.slice(i, i + cpLen))) decoded.push(byte);
    i += cpLen;
  }
  const decodedBuf = new Uint8Array(decoded);
  if (includesBytes(literalBytes, new Uint8Array([0xd0, 0xb0]))) {
    return "raw Cyrillic U+0430 (bytes D0 B0) in source instead of percent-encoded %D0%B0";
  }
  const latinA = new Uint8Array([0x2f, 0x2e, 0x61, 0x73]); // "/.as"
  if (bytesEqual(decodedBuf, latinA) || literal.includes("as")) {
    return "Latin 'a' (0x61) used instead of Cyrillic U+0430 (%D0%B0)";
  }
  if (decodedBuf.includes(0x61)) {
    return "decoded literal contains Latin 'a' (0x61) instead of Cyrillic U+0430 (D0 B0)";
  }
  const hex = [...decodedBuf]
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
  return `decoded literal bytes are ${hex}`;
}

// ---------------------------------------------------------------------------
// Extract the actual `buildAnimelibVideoUrl` video1 concatenation expression
// from Animelib.kt and evaluate it with REAL_ZONE / href. No hardcoded copy of
// the production shape: if it is rewritten into an unrecognized form, B1/B4e/B4f
// fail with CONCAT_SHAPE_ERROR.
// ---------------------------------------------------------------------------

function skipStringLiteral(src, i) {
  if (src.startsWith('"""', i)) {
    const end = src.indexOf('"""', i + 3);
    return end < 0 ? -1 : end + 3;
  }
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === "\\") {
      j += 2;
      continue;
    }
    if (src[j] === '"') return j + 1;
    j++;
  }
  return -1;
}

function skipCharLiteral(src, i) {
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === "\\") {
      j += 2;
      continue;
    }
    if (src[j] === "'") return j + 1;
    j++;
  }
  return -1;
}

function skipLineComment(src, i) {
  const nl = src.indexOf("\n", i);
  return nl < 0 ? src.length : nl + 1;
}

function skipBlockComment(src, i) {
  const end = src.indexOf("*/", i + 2);
  return end < 0 ? src.length : end + 2;
}

function findFunctionBody(src, name) {
  const re = new RegExp(`\\bfun\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return null;
  const openBrace = src.indexOf("{", m.index);
  if (openBrace < 0) return null;
  const bodyStart = openBrace + 1;
  let depth = 0;
  let i = openBrace;
  while (i < src.length) {
    if (src.startsWith("//", i)) {
      i = skipLineComment(src, i);
      continue;
    }
    if (src.startsWith("/*", i)) {
      i = skipBlockComment(src, i);
      continue;
    }
    if (src[i] === '"') {
      const next = skipStringLiteral(src, i);
      if (next < 0) return null;
      i = next;
      continue;
    }
    if (src[i] === "'") {
      const next = skipCharLiteral(src, i);
      if (next < 0) return null;
      i = next;
      continue;
    }
    if (src[i] === "{") {
      depth++;
      i++;
      continue;
    }
    if (src[i] === "}") {
      depth--;
      if (depth === 0) {
        return { body: src.slice(bodyStart, i), start: bodyStart, end: i };
      }
      i++;
      continue;
    }
    i++;
  }
  return null;
}

function collectFixUrlCalls(body) {
  const calls = [];
  let i = 0;
  while (i < body.length) {
    if (body.startsWith("//", i)) {
      i = skipLineComment(body, i);
      continue;
    }
    if (body.startsWith("/*", i)) {
      i = skipBlockComment(body, i);
      continue;
    }
    if (body[i] === '"') {
      const next = skipStringLiteral(body, i);
      i = next < 0 ? body.length : next;
      continue;
    }
    if (body[i] === "'") {
      const next = skipCharLiteral(body, i);
      i = next < 0 ? body.length : next;
      continue;
    }
    const callee = "UrlUtils.fixUrl(";
    if (body.startsWith(callee, i)) {
      const argStart = i + callee.length;
      let j = argStart;
      let depth = 1;
      let comma = -1;
      while (j < body.length && depth > 0) {
        if (body.startsWith("//", j)) {
          j = skipLineComment(body, j);
          continue;
        }
        if (body.startsWith("/*", j)) {
          j = skipBlockComment(body, j);
          continue;
        }
        if (body[j] === '"') {
          const next = skipStringLiteral(body, j);
          if (next < 0) return calls;
          j = next;
          continue;
        }
        if (body[j] === "'") {
          const next = skipCharLiteral(body, j);
          if (next < 0) return calls;
          j = next;
          continue;
        }
        const ch = body[j];
        if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          depth--;
          if (depth === 0) break;
        } else if (ch === "," && depth === 1 && comma < 0) {
          comma = j;
        }
        j++;
      }
      if (depth === 0) {
        const argsText = body.slice(argStart, j);
        const firstArg = (comma >= 0 ? body.slice(argStart, comma) : argsText).trim();
        calls.push({ firstArg, raw: `UrlUtils.fixUrl(${argsText})` });
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return calls;
}

function parseConcatExpr(expr) {
  const fail = () => ({
    ok: false,
    raw: expr,
    tokens: [],
    error: CONCAT_SHAPE_ERROR,
  });
  const tokens = [];
  let pos = 0;
  while (pos < expr.length) {
    if (/\s/.test(expr[pos])) {
      pos++;
      continue;
    }
    if (expr[pos] === "+") {
      tokens.push({ type: "plus" });
      pos++;
      continue;
    }
    if (expr[pos] === '"') {
      if (expr.startsWith('"""', pos)) return fail();
      let j = pos + 1;
      let value = "";
      let closed = false;
      while (j < expr.length) {
        const ch = expr[j];
        if (ch === "\\") {
          if (j + 1 >= expr.length) return fail();
          const esc = expr[j + 1];
          if (esc === "u" && j + 5 < expr.length) {
            const hex = expr.slice(j + 2, j + 6);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return fail();
            value += String.fromCharCode(parseInt(hex, 16));
            j += 6;
            continue;
          }
          const map = { '"': '"', "'": "'", "\\": "\\", n: "\n", r: "\r", t: "\t" };
          if (!(esc in map)) return fail();
          value += map[esc];
          j += 2;
          continue;
        }
        if (ch === "$") return fail();
        if (ch === '"') {
          closed = true;
          j++;
          break;
        }
        value += ch;
        j++;
      }
      if (!closed) return fail();
      tokens.push({ type: "string", value });
      pos = j;
      continue;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?/.exec(expr.slice(pos));
    if (m) {
      tokens.push({ type: "ident", value: m[0] });
      pos += m[0].length;
      continue;
    }
    return fail();
  }
  if (tokens.length === 0 || tokens.length % 2 === 0) return fail();
  for (let i = 0; i < tokens.length; i++) {
    if (i % 2 === 0) {
      if (tokens[i].type !== "string" && tokens[i].type !== "ident") return fail();
    } else if (tokens[i].type !== "plus") {
      return fail();
    }
  }
  return { ok: true, raw: expr, tokens, error: null };
}

function extractConcatExpr(source) {
  const fn = findFunctionBody(source, "buildAnimelibVideoUrl");
  if (!fn) {
    return { ok: false, raw: null, tokens: [], error: CONCAT_SHAPE_ERROR };
  }
  const calls = collectFixUrlCalls(fn.body);
  const zoneCalls = calls.filter((c) => /\b(?:Animelib\.)?VIDEO_PATH_ZONE\b/.test(c.firstArg));
  if (zoneCalls.length !== 1) {
    return {
      ok: false,
      raw: zoneCalls.map((c) => c.firstArg).join(" | ") || null,
      tokens: [],
      error: CONCAT_SHAPE_ERROR,
    };
  }
  return parseConcatExpr(zoneCalls[0].firstArg);
}

function main() {
  let sourceBytes;
  try {
    sourceBytes = Deno.readFileSync(ANIMELIB_URL);
  } catch (err) {
    record("SRC", "Animelib.kt readable", false, `cannot read ${ANIMELIB_PATH}: ${err.message}`);
    printAndExit();
    return;
  }
  const rawLines = splitRawLines(sourceBytes);
  const sourceText = decoder.decode(sourceBytes);
  const sourceLines = sourceText.split("\n");

  // ---- B6: VIDEO_PATH_ZONE byte-exact literal + exactly one declaration -------
  const declIdxs = [];
  for (let i = 0; i < rawLines.length; i++) {
    const text = decoder.decode(rawLines[i]);
    if (/\b(?:const\s+)?val\s+VIDEO_PATH_ZONE\s*=/.test(text)) declIdxs.push(i);
  }
  if (declIdxs.length !== 1) {
    record(
      "B6a",
      "source has exactly one VIDEO_PATH_ZONE declaration",
      false,
      `found ${declIdxs.length} declaration(s): lines ${declIdxs.map((i) => i + 1).join(", ") || "(none)"}`,
    );
  } else {
    const idx = declIdxs[0];
    record(
      "B6a",
      "source has exactly one VIDEO_PATH_ZONE declaration",
      true,
      `Animelib.kt:${idx + 1}: ${sourceLines[idx].trim()}`,
      `Animelib.kt:${idx + 1}`,
    );
    const lineText = sourceLines[idx];
    const m = lineText.match(/VIDEO_PATH_ZONE\s*=\s*"([^"]*)"/);
    if (m) sourceZone = m[1];
  }
  {
    let pass = false;
    let details = "";
    let lineInfo = "";
    if (declIdxs.length === 1) {
      const idx = declIdxs[0];
      const lineBytes = rawLines[idx];
      lineInfo = `Animelib.kt:${idx + 1}`;
      pass = includesBytes(lineBytes, REQUIRED_CONSTANT_BYTES);
      if (pass) {
        details = `Animelib.kt:${idx + 1}: ${sourceLines[idx].trim()}`;
      } else {
        const why = diagnoseConstantLine(sourceLines[idx]);
        details =
          `Animelib.kt:${idx + 1}: ${why}. ANIMELIB.md §2.1 trap: segment must be ` +
          'percent-encoded "/.%D0%B0s" (bytes 2E D0 B0 73 = "." + U+0430 + "s"); ' +
          "Latin a (0x61) or raw Cyrillic (D0 B0) returns 404";
      }
    } else {
      details = "VIDEO_PATH_ZONE declaration not unique";
    }
    record(
      "B6b",
      "VIDEO_PATH_ZONE bytes == 22 2F 2E 25 44 30 25 42 30 73 22",
      pass,
      details,
      lineInfo,
    );
  }

  // Extract the production video1 concatenation expression from buildAnimelibVideoUrl.
  // B1/B4e/B4f evaluate this exact token sequence with REAL_ZONE + href.
  parsedConcat = extractConcatExpr(sourceText);

  // ---- B1: video1 + root-relative href -> zone + double slash preserved ------
  {
    const r = buildAnimelibVideoUrl(VIDEO1_BASE, HREF);
    exactCheck(
      "B1",
      "video1 + root-relative href -> /.%D0%B0s//uploads/... (double slash preserved)",
      r.value,
      EXPECTED_VIDEO1_URL,
      [formatDiag(r.diag)],
      "Animelib.kt:928-937, UrlUtils.kt:29-34",
    );
  }

  // ---- B2: api.cdnlibs.org + href -> NO zone (risk 1 acceptance) -------------
  {
    const r = buildAnimelibVideoUrl(API_BASE, HREF);
    exactCheck(
      "B2",
      "api.cdnlibs.org + root-relative href -> https://api.cdnlibs.org/uploads/... (no zone)",
      r.value,
      EXPECTED_API_URL,
      [formatDiag(r.diag)],
      "Animelib.kt:928-937",
    );
  }

  // ---- B3: other host + href -> NO zone --------------------------------------
  {
    const r = buildAnimelibVideoUrl(OTHER_BASE, HREF);
    exactCheck(
      "B3",
      "other.example.org + root-relative href -> no zone",
      r.value,
      EXPECTED_OTHER_URL,
      [formatDiag(r.diag)],
      "Animelib.kt:928-937",
    );
  }

  // ---- B4: normalizeAnimelibVideoServer branches + fallback risk 2 -----------
  {
    const bare = normalizeAnimelibVideoServer("video1.cdnlibs.org");
    exactCheck(
      "B4a",
      "normalize('video1.cdnlibs.org') -> https://video1.cdnlibs.org",
      bare,
      VIDEO1_BASE,
      [],
      "Animelib.kt:911-925",
    );

    const proto = normalizeAnimelibVideoServer("//video1.cdnlibs.org");
    exactCheck(
      "B4b",
      "normalize('//video1.cdnlibs.org') -> https://video1.cdnlibs.org",
      proto,
      VIDEO1_BASE,
      [],
      "Animelib.kt:911-925",
    );

    const garbage = normalizeAnimelibVideoServer("::::");
    const garbagePass = garbage === null;
    record(
      "B4c",
      "normalize('::::') -> null",
      garbagePass,
      `actual=${JSON.stringify(garbage)}`,
      "Animelib.kt:911-925",
    );

    const empty = normalizeAnimelibVideoServer("");
    const emptyPass = empty === null;
    record(
      "B4d",
      "normalize('') -> null",
      emptyPass,
      `actual=${JSON.stringify(empty)}`,
      "Animelib.kt:911-925",
    );

    const rBare = buildAnimelibVideoUrl("video1.cdnlibs.org", HREF);
    exactCheck(
      "B4e",
      "buildAnimelibVideoUrl('video1.cdnlibs.org', href) -> B1 form",
      rBare.value,
      EXPECTED_VIDEO1_URL,
      [formatDiag(rBare.diag)],
      "Animelib.kt:928-937",
    );

    const rProto = buildAnimelibVideoUrl("//video1.cdnlibs.org", HREF);
    exactCheck(
      "B4f",
      "buildAnimelibVideoUrl('//video1.cdnlibs.org', href) -> B1 form",
      rProto.value,
      EXPECTED_VIDEO1_URL,
      [formatDiag(rProto.diag)],
      "Animelib.kt:928-937",
    );

    const rGarbage = buildAnimelibVideoUrl("::::", HREF);
    const rGarbagePass = rGarbage.value === null;
    record(
      "B4g",
      "buildAnimelibVideoUrl('::::', href) -> null (caller falls back, does not emptyList)",
      rGarbagePass,
      `actual=${JSON.stringify(rGarbage.value)}`,
      "Animelib.kt:928-937",
    );

    // Production caller must fall back to DEFAULT_VIDEO_SERVER + Log.w, not drop videos.
    const fallbackIdx = sourceLines.findIndex((line) =>
      line.includes("normalizeAnimelibVideoServer(serverUrl) ?: DEFAULT_VIDEO_SERVER.also"),
    );
    let fallbackOk = false;
    let fallbackDetail = "fallback construction not found";
    if (fallbackIdx >= 0) {
      const window = sourceLines.slice(fallbackIdx, fallbackIdx + 4).join("\n");
      fallbackOk =
        window.includes("android.util.Log.w") &&
        window.includes("falling back to $DEFAULT_VIDEO_SERVER") &&
        !/return\s+emptyList\s*\(\)/.test(window);
      fallbackDetail = `Animelib.kt:${fallbackIdx + 1}-${fallbackIdx + 3}: fallback to DEFAULT_VIDEO_SERVER + Log.w`;
    }
    record(
      "B4h",
      "invalid serverUrl falls back to DEFAULT_VIDEO_SERVER + Log.w (risk 2)",
      fallbackOk,
      fallbackDetail,
      fallbackIdx >= 0 ? `Animelib.kt:${fallbackIdx + 1}` : "",
    );
  }

  // ---- B5: negative protocol-relative href '//uploads/...' -> no zone -------
  {
    const href = "//" + HREF.slice(1);
    const r = buildAnimelibVideoUrl(VIDEO1_BASE, href);
    const pass =
      typeof r.value === "string" &&
      bytesEqual(utf8(r.value), utf8(EXPECTED_PROTOCOL_RELATIVE_URL)) &&
      r.diag.relativePath === false &&
      !r.value.includes(".%D0%B0s");
    const detail = pass
      ? r.value
      : `actual=${JSON.stringify(r.value)}\n       expected=${JSON.stringify(EXPECTED_PROTOCOL_RELATIVE_URL)}\n       ${formatDiag(r.diag)}`;
    record(
      "B5",
      "negative: href '//uploads/...' -> protocol-relative https://uploads/... and NO zone",
      pass,
      detail,
      "Animelib.kt:932-935",
    );
  }

  // ---- Row 19: ISO date parsed on seconds in UTC -----------------------------
  {
    const sdfIdx = sourceLines.findIndex((line) =>
      line.includes('SimpleDateFormat("yyyy-MM-dd\'T\'HH:mm:ss", Locale.ROOT)'),
    );
    const tzIdx = sourceLines.findIndex(
      (line, i) => i > sdfIdx && line.includes('timeZone = TimeZone.getTimeZone("UTC")'),
    );
    const tryParseIdx = sourceLines.findIndex((line) =>
      line.includes("date_upload = dateTimeFormatter.tryParse(date)"),
    );
    const pattern = "yyyy-MM-dd'T'HH:mm:ss";
    const sample = "2026-12-20T15:13:11.000000Z";
    const samplePrefix = sample.slice(0, 19);
    const sampleMatchesSecondsFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(samplePrefix);
    const pass =
      sdfIdx >= 0 &&
      tzIdx >= 0 &&
      tzIdx <= sdfIdx + 3 &&
      tryParseIdx >= 0 &&
      !pattern.includes("S") &&
      sampleMatchesSecondsFormat;
    const details = pass
      ? `Animelib.kt:${sdfIdx + 1}: SimpleDateFormat("${pattern}", Locale.ROOT)\n` +
        `       Animelib.kt:${tzIdx + 1}: timeZone = TimeZone.getTimeZone("UTC")\n` +
        `       Animelib.kt:${tryParseIdx + 1}: date_upload = dateTimeFormatter.tryParse(date)\n` +
        `       sample ${sample} parsed on seconds (${samplePrefix}), pattern has no fractional .SSSSSS`
      : `sdfLine=${sdfIdx + 1} tzLine=${tzIdx + 1} tryParseLine=${tryParseIdx + 1} ` +
        `sampleMatchesSecondsFormat=${sampleMatchesSecondsFormat}`;
    record(
      "R19",
      "row 19: ISO-8601 created_at parsed on seconds (yyyy-MM-dd'T'HH:mm:ss, UTC, no .SSSSSS)",
      pass,
      details,
      sdfIdx >= 0 ? `Animelib.kt:${sdfIdx + 1}` : "",
    );
  }

  // ---- Row 37: team split(',') -> trim -> filter isNotEmpty ------------------
  {
    const splitIdx = sourceLines.findIndex((line) => line.includes(".split(',')"));
    let chainOk = false;
    let chainDetail = "trim/filter chain not found";
    if (splitIdx >= 0) {
      const window = sourceLines.slice(splitIdx, splitIdx + 4);
      const joined = window.join("\n");
      chainOk =
        /\.split\(','\)/.test(joined) &&
        /\.map\s*\{\s*it\.trim\(\)\s*\}/.test(joined) &&
        /\.filter\s*\{\s*it\.isNotEmpty\(\)\s*\}/.test(joined);
      chainDetail = `Animelib.kt:${splitIdx + 1}-${splitIdx + 3}: ${window
        .slice(0, 4)
        .map((l) => l.trim())
        .join(" ")}`;
    }
    const teams = "AniDUB,"
      .split(",")
      .map((it) => it.trim())
      .filter((it) => it.length > 0);
    const simulationOk = teams.length === 1 && teams[0] === "AniDUB" && !teams.includes("");
    const pass = chainOk && simulationOk;
    const details = pass
      ? `${chainDetail}\n       simulation: "AniDUB," -> ${JSON.stringify(teams)} (no empty element)`
      : `chainOk=${chainOk} simulationOk=${simulationOk} teams=${JSON.stringify(teams)}`;
    record(
      "R37",
      "row 37: split(',').map(trim).filter(isNotEmpty) — 'AniDUB,' yields no empty element",
      pass,
      details,
      splitIdx >= 0 ? `Animelib.kt:${splitIdx + 1}` : "",
    );
  }

  // ---- Row 16: status 3 -> SAnime.UPCOMING under @OptIn(AnimiruOnly) ---------
  {
    const fnIdx = sourceLines.findIndex((line) =>
      line.includes("private fun convertStatus(status: Int): Int = when (status)"),
    );
    const optInIdx = sourceLines.findIndex(
      (line, i) => i < fnIdx && line.includes("@OptIn(AnimiruOnly::class)"),
    );
    const branchIdx = sourceLines.findIndex(
      (line, i) => i > fnIdx && /\b3\s*->\s*SAnime\.UPCOMING\b/.test(line),
    );
    const pass =
      fnIdx >= 0 &&
      optInIdx >= 0 &&
      fnIdx - optInIdx <= 2 &&
      branchIdx >= 0 &&
      branchIdx <= fnIdx + 15;
    const details = pass
      ? `Animelib.kt:${optInIdx + 1}: @OptIn(AnimiruOnly::class)\n` +
        `       Animelib.kt:${fnIdx + 1}: convertStatus(status: Int)\n` +
        `       Animelib.kt:${branchIdx + 1}: 3 -> SAnime.UPCOMING (= 7 in SAnime)`
      : `optInLine=${optInIdx + 1} fnLine=${fnIdx + 1} branchLine=${branchIdx + 1}`;
    record(
      "R16",
      "row 16: status 3 -> SAnime.UPCOMING (=7) with @OptIn(AnimiruOnly)",
      pass,
      details,
      branchIdx >= 0 ? `Animelib.kt:${branchIdx + 1}` : "",
    );
  }

  // ---- Row 29: Kodik JS loop uses until, not ..length (no OOB) --------------
  {
    const untilIdx = sourceLines.findIndex((line) =>
      line.includes("for (i in atob.range.last until jsScript.length)"),
    );
    const hasBadRange = sourceLines.some((line) =>
      /atob\.range\.last\s*\.\.\s*jsScript\.length/.test(line),
    );
    const badIdx = sourceLines.findIndex((line) =>
      /atob\.range\.last\s*\.\.\s*jsScript\.length/.test(line),
    );
    const pass = untilIdx >= 0 && !hasBadRange;
    const details = pass
      ? `Animelib.kt:${untilIdx + 1}: for (i in atob.range.last until jsScript.length) — last index is length-1`
      : `untilLine=${untilIdx + 1} badRangeLine=${badIdx + 1}`;
    record(
      "R29",
      "row 29: for (i in atob.range.last until jsScript.length) — no ..length OOB",
      pass,
      details,
      untilIdx >= 0 ? `Animelib.kt:${untilIdx + 1}` : "",
    );
  }

  printAndExit();
}

function printAndExit() {
  console.log("URL-guard: deterministic offline source-level regression test");
  console.log("Runner: deno run --allow-read tools/url_guard.mjs");
  console.log(`Source: ${ANIMELIB_PATH}`);
  console.log(`Reference href: ${HREF}`);
  console.log("");
  for (const r of results) {
    console.log(`[${r.pass ? "PASS" : "FAIL"}] ${r.id} ${r.name}`);
    if (r.details) console.log(`       ${r.details}`);
  }
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  const passIds = results.filter((r) => r.pass).map((r) => r.id);
  const failIds = results.filter((r) => !r.pass).map((r) => r.id);
  console.log("");
  console.log(`Passed: ${passIds.join(" ") || "(none)"}`);
  console.log(`Failed: ${failIds.join(" ") || "(none)"}`);
  console.log(`Summary: ${passed} passed, ${failed} failed, ${results.length} total`);
  Deno.exitCode = failed === 0 ? 0 : 1;
}

main();
