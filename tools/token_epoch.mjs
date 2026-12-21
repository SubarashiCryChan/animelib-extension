// Deterministic, offline source-level guard for the Animelib token revision-epoch mechanism
// (DESIGN.md v3 §Motion: consistency key = revision epoch, not token value).
// No network, no sleep, no timers.
//
// Runner: deno run --allow-read tools/token_epoch.mjs
// (Node is not required and not referenced.)
//
// The mechanism is EXTRACTED from Animelib.kt (workspace shape + names + operators), never
// copied. If the construction is rewritten into an unrecognized form, every affected case
// fails with "epoch mechanism shape changed, update guard".
//
// Exit 0 only if every case passes; exit 1 if any case fails or any construction is unrecognized.

const WORKSPACE = new URL("../", import.meta.url);
// Source under test. Default: this repo's own module, at the same relative path as
// upstream. Pass a path as argv[0] to point the guard at another checkout, e.g.
//   deno run --allow-read tools/token_epoch.mjs vendor/anime-extensions/src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt
const SRC_REL = Deno.args[0] ?? "src/ru/animelib/src/eu/kanade/tachiyomi/animeextension/ru/animelib/Animelib.kt";
const ANIMELIB_URL = new URL(SRC_REL, WORKSPACE);
const ANIMELIB_REL = SRC_REL;
const ANIMELIB_PATH = decodeURIComponent(ANIMELIB_URL.pathname);

const SHAPE = "epoch mechanism shape changed, update guard";
const decoder = new TextDecoder();

const results = [];

function record(id, name, pass, details, lineInfo = "") {
  results.push({ id, name, pass, details, lineInfo });
}

// ---------------------------------------------------------------------------
// Source scanning helpers (comments and string/char literals are masked out
// for structural scanning; the mask keeps offsets identical to the source).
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

function maskNonCode(src) {
  const chars = src.split("");
  let i = 0;
  const blank = (from, to) => {
    for (let j = from; j < to && j < src.length; j++) {
      if (chars[j] !== "\n") chars[j] = " ";
    }
  };
  while (i < src.length) {
    if (src.startsWith("//", i)) {
      const end = skipLineComment(src, i);
      blank(i, end);
      i = end;
      continue;
    }
    if (src.startsWith("/*", i)) {
      const end = skipBlockComment(src, i);
      blank(i, end);
      i = end;
      continue;
    }
    if (src[i] === '"') {
      const end = skipStringLiteral(src, i);
      if (end < 0) break;
      blank(i, end);
      i = end;
      continue;
    }
    if (src[i] === "'") {
      const end = skipCharLiteral(src, i);
      if (end < 0) break;
      blank(i, end);
      i = end;
      continue;
    }
    i++;
  }
  return chars.join("");
}

function makeLocator(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "\n") starts.push(i + 1);
  }
  return (offset) => {
    if (offset < 0) return 1;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function matchPair(code, openIdx, openCh, closeCh) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    if (code[i] === openCh) depth++;
    else if (code[i] === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text) {
  const parts = [];
  let start = 0;
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (
      ch === "," &&
      depthParen === 0 &&
      depthBrace === 0 &&
      depthBracket === 0
    ) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Extract every function declaration with a block body or a single-expression body.
// Works on masked code so comments/strings cannot forge a declaration or a brace.
function extractFunctions(code) {
  const out = [];
  const re = /\bfun\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    const name = m[1];
    const openParen = code.indexOf("(", m.index);
    const closeParen = matchPair(code, openParen, "(", ")");
    if (closeParen < 0) continue;
    let i = closeParen + 1;
    let kind = null;
    let bodyStart = -1;
    let bodyEnd = -1;
    while (i < code.length) {
      if (code.startsWith("fun ", i) || code.startsWith("fun\n", i)) break;
      const ch = code[i];
      if (ch === "{") {
        kind = "block";
        bodyStart = i + 1;
        const close = matchPair(code, i, "{", "}");
        if (close < 0) break;
        bodyEnd = close;
        break;
      }
      if (ch === "=") {
        kind = "expr";
        bodyStart = i + 1;
        let k = i + 1;
        while (k < code.length && code[k] !== "\n") {
          if (code[k] === "{") break;
          k++;
        }
        if (k < code.length && code[k] === "{") {
          const close = matchPair(code, k, "{", "}");
          bodyEnd = close < 0 ? code.length : close + 1;
        } else {
          const nl = code.indexOf("\n", i + 1);
          bodyEnd = nl < 0 ? code.length : nl;
        }
        break;
      }
      i++;
    }
    if (bodyStart < 0) continue;
    out.push({
      name,
      declStart: m.index,
      openParen,
      closeParen,
      paramsText: code.slice(openParen + 1, closeParen),
      body: code.slice(bodyStart, bodyEnd),
      bodyStart,
      bodyEnd,
      kind,
    });
  }
  return out;
}

// Collect direct calls `callee(...)` with top-level argument texts and source offsets.
// `callee` is matched literally; identifier boundaries are enforced.
function collectCalls(body, callee, baseOffset = 0) {
  const calls = [];
  const isIdentChar = (ch) => /[A-Za-z0-9_$]/.test(ch);
  const identStart = /[A-Za-z_$]/.test(callee[0]);
  const identEnd = isIdentChar(callee[callee.length - 1]);
  let i = 0;
  while (i < body.length) {
    if (body.startsWith(callee, i)) {
      const beforeOk = !identStart || i === 0 || !isIdentChar(body[i - 1]);
      const afterCallee = i + callee.length;
      const afterOk = !identEnd || afterCallee >= body.length || !isIdentChar(body[afterCallee]);
      if (beforeOk && afterOk) {
        let j = afterCallee;
        while (j < body.length && /\s/.test(body[j])) j++;
        if (body[j] === "(") {
          const close = matchPair(body, j, "(", ")");
          if (close > 0) {
            const argsText = body.slice(j + 1, close);
            calls.push({
              args: splitTopLevel(argsText),
              argsText,
              raw: body.slice(i, close + 1),
              start: baseOffset + i,
              openParen: baseOffset + j,
              closeParen: baseOffset + close,
            });
            i = close + 1;
            continue;
          }
        }
      }
    }
    i++;
  }
  return calls;
}

function extractConstants(original) {
  const map = new Map();
  const re = /\bconst\s+val\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(original))) {
    map.set(m[1], { value: m[2], offset: m.index });
  }
  return map;
}

function resolveStringConst(constants, name) {
  const c = constants.get(name);
  return c ? c.value : null;
}

// Extract the EditTextPreference block whose change listener calls `resetFn`.
function findTokenPreferenceBlock(code, resetFnName, loc) {
  const blocks = [];
  const re = /\bEditTextPreference\s*\([^)]*\)\s*\.\s*apply\s*\{/g;
  let m;
  while ((m = re.exec(code))) {
    const open = code.lastIndexOf("{", m.index + m[0].length - 1);
    const close = matchPair(code, open, "{", "}");
    if (close < 0) continue;
    const body = code.slice(open + 1, close);
    if (collectCalls(body, resetFnName, open + 1).length > 0) {
      const keyMatch = /\bkey\s*=\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(body);
      blocks.push({
        open,
        close,
        body,
        bodyStart: open + 1,
        keyConst: keyMatch ? keyMatch[1] : null,
        keyOffset: keyMatch ? open + 1 + keyMatch.index : open,
      });
    }
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Structured extraction from Animelib.kt
// ---------------------------------------------------------------------------

function main() {
  let sourceBytes;
  try {
    sourceBytes = Deno.readFileSync(ANIMELIB_URL);
  } catch (err) {
    record("SRC", "Animelib.kt readable", false, `cannot read ${ANIMELIB_PATH}: ${err.message}`);
    printAndExit();
    return;
  }
  const original = decoder.decode(sourceBytes);
  const code = maskNonCode(original);
  const loc = makeLocator(original);
  const at = (offset) => `${ANIMELIB_REL}:${loc(offset)}`;
  const constants = extractConstants(original);
  const functions = extractFunctions(code);
  const fn = (name) => functions.find((f) => f.name === name) || null;

  // ---- locate the epoch reset: the only function that increments a pref key by +1 --------
  const resetCandidates = [];
  for (const f of functions) {
    const puts = collectCalls(f.body, "putLong", f.bodyStart);
    for (const c of puts) {
      if (c.args.length !== 2) continue;
      const keyConst = c.args[0].trim();
      const expr = c.args[1].trim();
      const deltaM = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\+\s*(\d+)L?\s*$/.exec(expr);
      if (!deltaM) continue;
      if (!constants.has(keyConst)) continue;
      resetCandidates.push({ fn: f, call: c, keyConst, expr, deltaFn: deltaM[1], delta: Number(deltaM[2]) });
    }
  }
  if (resetCandidates.length !== 1) {
    record(
      "E1",
      "epoch increment exists in resetTokenObservation and fires on every token pref change",
      false,
      `${at(0)}: ${SHAPE} (expected exactly one putLong(KEY, reader() + N) increment, found ${resetCandidates.length})`,
    );
    record(
      "SIM1",
      "A→B→A: late response from previous revision is rejected",
      false,
      `${at(0)}: ${SHAPE} (epoch increment not extracted)`,
    );
    printAndExit();
    return;
  }
  const resetInfo = resetCandidates[0];
  const resetFn = resetInfo.fn;
  const epochConst = resetInfo.keyConst;
  const epochDelta = resetInfo.delta;
  if (!Number.isInteger(epochDelta) || epochDelta <= 0) {
    record("E1", "epoch delta is a positive integer", false, `${at(resetInfo.call.start)}: ${SHAPE} (delta=${resetInfo.expr})`);
    printAndExit();
    return;
  }
  if (!constants.has(epochConst)) {
    record("E1", "epoch pref key resolves to a string constant", false, `${at(resetInfo.call.start)}: ${SHAPE} (const ${epochConst} missing)`);
    printAndExit();
    return;
  }
  const epochKey = resolveStringConst(constants, epochConst);

  // ---- token preference block + token key + getters --------------------------------------
  const tokenBlocks = findTokenPreferenceBlock(code, resetFn.name, loc);
  if (tokenBlocks.length !== 1 || !tokenBlocks[0].keyConst || !constants.has(tokenBlocks[0].keyConst)) {
    record(
      "E1",
      "epoch increment exists in resetTokenObservation and fires on every token pref change",
      false,
      `${at(resetFn.declStart)}: ${SHAPE} (cannot uniquely locate token EditTextPreference whose listener calls ${resetFn.name})`,
    );
    printAndExit();
    return;
  }
  const tokenBlock = tokenBlocks[0];
  const tokenKeyConst = tokenBlock.keyConst;
  const tokenKey = resolveStringConst(constants, tokenKeyConst);
  if (!tokenKey || tokenKey === epochKey) {
    record("E1", "epoch key is distinct from token key", false, `${at(tokenBlock.keyOffset)}: ${SHAPE} (tokenKey=${tokenKey}, epochKey=${epochKey})`);
    printAndExit();
    return;
  }

  const tokenGetter = functions.find((f) =>
    new RegExp(`preferences\\.getString\\(\\s*${escapeRegExp(tokenKeyConst)}\\b`).test(f.body),
  );
  const epochGetter = functions.find((f) =>
    new RegExp(`preferences\\.getLong\\(\\s*${escapeRegExp(epochConst)}\\b`).test(f.body),
  );
  if (!tokenGetter || !epochGetter) {
    record(
      "E2",
      "epoch getter reads the same epoch key that reset increments",
      false,
      `${at(resetInfo.call.start)}: ${SHAPE} (tokenGetter=${tokenGetter ? tokenGetter.name : "missing"}, epochGetter=${epochGetter ? epochGetter.name : "missing"})`,
    );
    printAndExit();
    return;
  }

  // ---- (а) increment on every token pref change ------------------------------------------
  {
    const listenerIdx = tokenBlock.body.indexOf("setOnPreferenceChangeListener");
    let listenerBody = null;
    let listenerStart = -1;
    if (listenerIdx >= 0) {
      const brace = tokenBlock.body.indexOf("{", listenerIdx);
      if (brace >= 0) {
        const close = matchPair(tokenBlock.body, brace, "{", "}");
        if (close > brace) {
          listenerBody = tokenBlock.body.slice(brace + 1, close);
          listenerStart = tokenBlock.bodyStart + brace + 1;
        }
      }
    }
    const resetCall = listenerBody
      ? new RegExp(`^\\s*${escapeRegExp(resetFn.name)}\\s*\\(`, "m").exec(listenerBody)
      : null;

    // Epoch write must not live in only one branch of the clear/save if (token.isEmpty()).
    const ifMatch = /if\s*\(\s*token\.isEmpty\(\)\s*\)\s*\{/.exec(resetFn.body);
    let epochWriteCoversAll = false;
    let branchDetail = "token.isEmpty() branch not found";
    if (ifMatch) {
      const thenOpen = resetFn.body.indexOf("{", ifMatch.index);
      const thenClose = matchPair(resetFn.body, thenOpen, "{", "}");
      let elseOpen = -1;
      let elseClose = -1;
      const afterThen = resetFn.body.slice(thenClose + 1);
      const elseM = /^\s*else\s*\{/.exec(afterThen);
      if (elseM) {
        elseOpen = thenClose + 1 + afterThen.indexOf("{");
        elseClose = matchPair(resetFn.body, elseOpen, "{", "}");
      }
      const w = resetInfo.call.start - resetFn.bodyStart;
      const inThen = w > thenOpen && w < thenClose;
      const inElse = elseOpen >= 0 && w > elseOpen && w < elseClose;
      epochWriteCoversAll = (!inThen && !inElse) || (inThen && inElse);
      branchDetail = `written ${inThen ? "inside clear branch" : inElse ? "inside save branch" : "before clear/save branches"}`;
    }

    const pass =
      resetCall !== null &&
      epochWriteCoversAll &&
      resetInfo.deltaFn === epochGetter.name;
    const details = [
      `${at(tokenBlock.bodyStart + (listenerIdx < 0 ? 0 : listenerIdx))}: token pref change listener calls ${resetFn.name} unconditionally`,
      `${at(resetInfo.call.start)}: ${epochConst} = "${epochKey}" incremented by ${epochDelta} (${resetInfo.expr}), ${branchDetail}`,
      `${at(tokenBlock.keyOffset)}: token key ${tokenKeyConst} = "${tokenKey}"`,
    ].join("\n       ");
    record(
      "E1",
      "epoch increment exists in resetTokenObservation and fires on every token pref change (save/replace/clear)",
      pass && listenerIdx >= 0,
      pass && listenerIdx >= 0
        ? details
        : `${at(listenerStart >= 0 ? listenerStart : resetFn.declStart)}: ${SHAPE} (listenerCall=${resetCall !== null}, epochWriteCoversAll=${epochWriteCoversAll}, deltaFnMatchesGetter=${resetInfo.deltaFn === epochGetter.name}, ${branchDetail})`,
      at(tokenBlock.bodyStart + Math.max(0, listenerIdx)),
    );
  }

  // ---- (E2) epoch getter reads the same key ----------------------------------------------
  {
    const pass = epochGetter.body.includes(epochConst) && tokenGetter.body.includes(tokenKeyConst);
    record(
      "E2",
      "current epoch reader and token reader use the extracted pref keys",
      pass,
      pass
        ? `${at(epochGetter.declStart)}: ${epochGetter.name}() reads ${epochConst} = "${epochKey}"\n       ${at(tokenGetter.declStart)}: ${tokenGetter.name}() reads ${tokenKeyConst} = "${tokenKey}"`
        : `${at(epochGetter.declStart)}: ${SHAPE} (getter bodies do not reference extracted keys)`,
      at(epochGetter.declStart),
    );
  }

  // ---- recordTokenObservation + state keys ------------------------------------------------
  const recordFn = fn("recordTokenObservation");
  let stateKey = null;
  let timeKey = null;
  let fpKey = null;
  let stateKeyConst = null;
  let timeKeyConst = null;
  let fpKeyConst = null;
  if (recordFn) {
    const putStrings = collectCalls(recordFn.body, "putString", recordFn.bodyStart);
    const putLongs = collectCalls(recordFn.body, "putLong", recordFn.bodyStart);
    for (const c of putStrings) {
      if (c.args.length < 2) continue;
      const key = c.args[0].trim();
      const val = c.args[1].trim();
      if (!constants.has(key)) continue;
      if (/tokenFingerprint\s*\(/.test(val)) {
        fpKeyConst = key;
        fpKey = resolveStringConst(constants, key);
      } else if (!/\)/.test(val) && !stateKeyConst) {
        stateKeyConst = key;
        stateKey = resolveStringConst(constants, key);
      }
    }
    for (const c of putLongs) {
      if (c.args.length < 2) continue;
      const key = c.args[0].trim();
      if (!constants.has(key)) continue;
      if (key === epochConst) continue;
      if (/currentTimeMillis/.test(c.args[1])) {
        timeKeyConst = key;
        timeKey = resolveStringConst(constants, key);
      }
    }
  }
  if (!recordFn || !stateKey || !timeKey || !fpKey || !stateKeyConst || !timeKeyConst || !fpKeyConst) {
    record(
      "O1",
      "recordTokenObservation compares epoch and never re-reads currentToken",
      false,
      `${at(recordFn ? recordFn.declStart : 0)}: ${SHAPE} (cannot extract recordTokenObservation state/time/fp keys)`,
    );
    printAndExit();
    return;
  }
  if ([stateKey, timeKey, fpKey].includes(tokenKey) || [stateKey, timeKey, fpKey].includes(epochKey)) {
    record("O1", "state/time/fingerprint keys are distinct from token/epoch keys", false, `${at(recordFn.declStart)}: ${SHAPE} (key collision)`);
    printAndExit();
    return;
  }

  // ---- reset rules (v2 preserved): clear removes state, save sets neutral/time 0/fp ------
  let neutralValue = null;
  let resetRulesOk = false;
  {
    const body = resetFn.body;
    const ifMatch = /if\s*\(\s*token\.isEmpty\(\)\s*\)\s*\{/.exec(body);
    let clearRemoves = false;
    let saveNeutral = false;
    let saveTimeZero = false;
    let saveFp = false;
    if (ifMatch) {
      const thenOpen = body.indexOf("{", ifMatch.index);
      const thenClose = matchPair(body, thenOpen, "{", "}");
      const thenBody = body.slice(thenOpen + 1, thenClose);
      clearRemoves =
        thenBody.includes(`remove(${stateKeyConst})`) &&
        thenBody.includes(`remove(${timeKeyConst})`) &&
        thenBody.includes(`remove(${fpKeyConst})`);
      const afterThen = body.slice(thenClose + 1);
      const elseM = /^\s*else\s*\{/.exec(afterThen);
      if (elseM) {
        const elseOpen = thenClose + 1 + afterThen.indexOf("{");
        const elseClose = matchPair(body, elseOpen, "{", "}");
        const elseBody = body.slice(elseOpen + 1, elseClose);
        const neutralPut = new RegExp(
          `putString\\(\\s*${escapeRegExp(stateKeyConst)}\\s*,\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\)`,
        ).exec(elseBody);
        if (neutralPut) {
          neutralValue = resolveStringConst(constants, neutralPut[1]) ?? neutralPut[1];
          saveNeutral = true;
        }
        saveTimeZero = new RegExp(
          `putLong\\(\\s*${escapeRegExp(timeKeyConst)}\\s*,\\s*0L?\\s*\\)`,
        ).test(elseBody);
        saveFp = new RegExp(
          `putString\\(\\s*${escapeRegExp(fpKeyConst)}\\s*,\\s*tokenFingerprint\\(`,
        ).test(elseBody);
      }
    }
    resetRulesOk = clearRemoves && saveNeutral && saveTimeZero && saveFp;
    record(
      "R0",
      "reset rules preserved: clear removes state/time/fp; save sets neutral/time 0/fp",
      resetRulesOk,
      resetRulesOk
        ? `${at(resetFn.declStart)}: clear -> remove(${stateKeyConst}, ${timeKeyConst}, ${fpKeyConst}); save -> state="${neutralValue}", time=0, fp=tokenFingerprint(token)`
        : `${at(resetFn.declStart)}: ${SHAPE} (clearRemoves=${clearRemoves}, saveNeutral=${saveNeutral}, saveTimeZero=${saveTimeZero}, saveFp=${saveFp})`,
      at(resetFn.declStart),
    );
  }

  // ---- snapshot (token + epoch) construction ---------------------------------------------
  const snapshotClass = /data\s+class\s+TokenSnapshot\s*\(([^)]*)\)/.exec(code);
  let tokenField = null;
  let epochField = null;
  if (snapshotClass) {
    const fields = splitTopLevel(snapshotClass[1]).map((p) => {
      const m = /^val\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(p.trim());
      return m ? { name: m[1], type: m[2] } : null;
    }).filter(Boolean);
    for (const f of fields) {
      if (f.type === "String" || /token/i.test(f.name)) tokenField = f.name;
      if (f.type === "Long" || f.type === "Int" || /epoch/i.test(f.name)) epochField = f.name;
    }
    if (tokenField === epochField) {
      tokenField = null;
      epochField = null;
    }
  }
  if (!snapshotClass || !tokenField || !epochField) {
    record(
      "S1",
      "single snapshot captures token + epoch",
      false,
      `${at(snapshotClass ? snapshotClass.index : 0)}: ${SHAPE} (TokenSnapshot(token, epoch) declaration not recognized)`,
    );
    printAndExit();
    return;
  }

  const snapshotCandidates = [];
  for (const f of functions) {
    const calls = collectCalls(f.body, "TokenSnapshot", f.bodyStart);
    for (const c of calls) {
      if (c.args.length === 2) snapshotCandidates.push({ fn: f, call: c });
    }
  }
  if (snapshotCandidates.length !== 1) {
    record(
      "S1",
      "single snapshot captures token + epoch",
      false,
      `${at(0)}: ${SHAPE} (expected exactly one TokenSnapshot(a, b) construction inside a function, found ${snapshotCandidates.length})`,
    );
    printAndExit();
    return;
  }
  const snapshotInfo = snapshotCandidates[0];
  const snapshotFn = snapshotInfo.fn;
  {
    const arg0 = snapshotInfo.call.args[0];
    const arg1 = snapshotInfo.call.args[1];
    const arg0Ok = new RegExp(`\\b${escapeRegExp(tokenGetter.name)}\\s*\\(\\s*\\)`).test(arg0);
    const arg1Ok = new RegExp(`\\b${escapeRegExp(epochGetter.name)}\\s*\\(\\s*\\)`).test(arg1);
    const locked = /synchronized\s*\(/.test(snapshotFn.body);
    const pass = arg0Ok && arg1Ok && locked;
    record(
      "S1",
      "single snapshot captures token + epoch atomically before request",
      pass,
      pass
        ? `${at(snapshotInfo.call.start)}: ${snapshotFn.name}(): TokenSnapshot(${tokenGetter.name}(), ${epochGetter.name}()) under synchronized lock`
        : `${at(snapshotInfo.call.start)}: ${SHAPE} (tokenArg=${arg0Ok}, epochArg=${arg1Ok}, synchronized=${locked}; args=${JSON.stringify(snapshotInfo.call.args)})`,
      at(snapshotInfo.call.start),
    );
  }

  // ---- fetchHosterList takes ONE snapshot before dispatch and reuses it -------------------
  const fetchFn = fn("fetchHosterList");
  let snapVar = null;
  let snapBindingOffset = -1;
  {
    if (!fetchFn) {
      record("S2", "fetchHosterList snapshots once, tags request, passes same snapshot to observers", false, `${at(0)}: ${SHAPE} (fetchHosterList not found)`);
      printAndExit();
      return;
    }
    const snapCalls = collectCalls(fetchFn.body, snapshotFn.name, fetchFn.bodyStart);
    const bindRe = new RegExp(`\\bval\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*${escapeRegExp(snapshotFn.name)}\\s*\\(\\s*\\)`);
    const bindM = bindRe.exec(fetchFn.body);
    const bindPos = bindM ? fetchFn.bodyStart + bindM.index : -1;
    const newCallIdx = fetchFn.body.search(/\.\s*newCall\s*\(|client\s*\.\s*newCall\s*\(/);
    const newCallOffset = newCallIdx >= 0 ? fetchFn.bodyStart + newCallIdx : -1;

    const reqCalls = collectCalls(fetchFn.body, "videoRequest", fetchFn.bodyStart);
    const videoReqFn = fn("videoRequest");
    let reqArgOk = false;
    let videoReqTagOk = false;
    let videoReqParam = null;
    let videoReqCallOffset = -1;
    if (reqCalls.length === 1 && videoReqFn) {
      const call = reqCalls[0];
      videoReqCallOffset = call.start;
      const params = splitTopLevel(videoReqFn.paramsText).map((p) => {
        const pm = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_.<>?]*)/.exec(p.trim());
        return pm ? { name: pm[1], type: pm[2] } : null;
      }).filter(Boolean);
      const snapParamIdx = params.findIndex((p) => p.type === "TokenSnapshot");
      if (snapParamIdx >= 0 && bindM) {
        videoReqParam = params[snapParamIdx].name;
        reqArgOk = call.args[snapParamIdx] === bindM[1];
        const tags = collectCalls(videoReqFn.body, "tag", videoReqFn.bodyStart);
        videoReqTagOk = tags.some((t) =>
          t.args.length === 2 &&
          /^TokenSnapshot::class(?:\.java)?$/.test(t.args[0].trim()) &&
          t.args[1].trim() === videoReqParam
        );
      }
    }

    const obsCalls = {};
    for (const observerName of ["observeEpisodeResponse", "observeEpisodeFailure"]) {
      const calls = collectCalls(fetchFn.body, observerName, fetchFn.bodyStart);
      obsCalls[observerName] = calls.length === 1 && bindM && calls[0].args[calls[0].args.length - 1] === bindM[1];
    }
    const sameSnapshotToObservers = obsCalls.observeEpisodeResponse && obsCalls.observeEpisodeFailure;
    const pass =
      snapCalls.length === 1 &&
      bindM !== null &&
      bindPos >= 0 &&
      newCallOffset > bindPos &&
      videoReqCallOffset > bindPos &&
      reqArgOk &&
      videoReqTagOk &&
      sameSnapshotToObservers;
    if (bindM) {
      snapVar = bindM[1];
      snapBindingOffset = bindPos;
    }
    record(
      "S2",
      "fetchHosterList takes ONE snapshot before dispatch, tags the request, and passes the same snapshot to both observers",
      pass,
      pass
        ? `${at(snapBindingOffset)}: val ${snapVar} = ${snapshotFn.name}() before newCall\n       ${at(videoReqCallOffset)}: videoRequest(episode, ${snapVar}) attaches tag(TokenSnapshot::class.java, ${videoReqParam})\n       ${at(fetchFn.bodyStart + fetchFn.body.indexOf("observeEpisodeResponse"))}: observeEpisodeResponse(..., ${snapVar})\n       ${at(fetchFn.bodyStart + fetchFn.body.indexOf("observeEpisodeFailure"))}: observeEpisodeFailure(..., ${snapVar})`
        : `${at(fetchFn.declStart)}: ${SHAPE} (snapCalls=${snapCalls.length}, bind=${!!bindM}, bindBeforeNewCall=${bindPos >= 0 && newCallOffset > bindPos}, reqArgOk=${reqArgOk}, videoReqTagOk=${videoReqTagOk}, sameSnapshotToObservers=${sameSnapshotToObservers})`,
      at(fetchFn.declStart),
    );
  }

  // ---- (в) epoch comparison in each of the three observers -------------------------------
  const observerOps = {};
  const observerNames = ["recordTokenObservation", "observeEpisodeResponse", "observeEpisodeFailure"];
  observerNames.forEach((observerName, idx) => {
    const id = `O${idx + 1}`;
    const f = fn(observerName);
    const name = `${observerName} compares snapshot epoch with current epoch (no token-value check)`;
    if (!f) {
      record(id, name, false, `${at(0)}: ${SHAPE} (${observerName} not found)`);
      return;
    }
    const params = splitTopLevel(f.paramsText).map((p) => {
      const pm = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_.<>?]*)/.exec(p.trim());
      return pm ? { name: pm[1], type: pm[2] } : null;
    }).filter(Boolean);
    const snapParam = params.find((p) => p.type === "TokenSnapshot");
    if (!snapParam) {
      record(id, name, false, `${at(f.declStart)}: ${SHAPE} (no TokenSnapshot parameter in ${observerName})`);
      return;
    }
    const p = escapeRegExp(snapParam.name);
    const e = escapeRegExp(epochGetter.name);
    const ep = escapeRegExp(epochField);
    const guardRe1 = new RegExp(`\\bif\\s*\\(\\s*${p}\\.${ep}\\s*(==|!=)\\s*${e}\\s*\\(\\s*\\)\\s*\\)\\s*return\\b`);
    const guardRe2 = new RegExp(`\\bif\\s*\\(\\s*${e}\\s*\\(\\s*\\)\\s*(==|!=)\\s*${p}\\.${ep}\\s*\\)\\s*return\\b`);
    const m1 = guardRe1.exec(f.body);
    const m2 = guardRe2.exec(f.body);
    const guardMatch = m1 || m2;
    const guardOffset = guardMatch ? f.bodyStart + guardMatch.index : f.declStart;
    const readsCurrentToken = new RegExp(`\\b${escapeRegExp(tokenGetter.name)}\\s*\\(`).test(f.body);
    const readsTokenPref = new RegExp(`preferences\\.getString\\(\\s*${escapeRegExp(tokenKeyConst)}\\b`).test(f.body);
    const pass = guardMatch !== null && !readsCurrentToken && !readsTokenPref;
    if (guardMatch) {
      let op = guardMatch[1];
      // Normalize reversed form `currentEpoch() != snapshot.epoch` to snapshot-vs-current order.
      if (m2 && !m1) {
        op = op === "!=" ? "!=" : "==";
      }
      observerOps[observerName] = { op, offset: guardOffset, param: snapParam.name };
    }
    record(
      id,
      name,
      pass,
      pass
        ? `${at(guardOffset)}: if (${snapParam.name}.${epochField} ${observerOps[observerName].op} ${epochGetter.name}()) return; no ${tokenGetter.name}()/token-pref value check in ${observerName}`
        : `${at(guardOffset)}: ${SHAPE} (epochGuard=${guardMatch !== null}, readsCurrentToken=${readsCurrentToken}, readsTokenPref=${readsTokenPref})`,
      at(guardOffset),
    );
  });

  // ---- (г) interceptor uses the tagged snapshot, never re-reads the preference ------------
  const interceptorFn = fn("requestInterceptor");
  let interceptorInfo = null;
  {
    const name = "requestInterceptor uses request-tagged snapshot for Authorization and never re-reads currentToken/epoch";
    if (!interceptorFn) {
      record("I1", name, false, `${at(0)}: ${SHAPE} (requestInterceptor not found)`);
    } else {
      const body = interceptorFn.body;
      const tagRe = new RegExp(
        `\\bval\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*request\\.tag\\(\\s*TokenSnapshot::class(?:\\.java)?\\s*\\)(?:\\s*\\?:\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\(\\s*\\))?`,
      );
      const tagM = tagRe.exec(body);
      const tagOffset = tagM ? interceptorFn.bodyStart + tagM.index : interceptorFn.declStart;
      const tagVar = tagM ? tagM[1] : null;
      const fallbackFn = tagM && tagM[2] ? tagM[2] : null;
      const usesSnapshotField = tagVar
        ? new RegExp(`\\b${escapeRegExp(tagVar)}\\.${escapeRegExp(tokenField)}\\b`).test(body)
        : false;
      const directTokenRead = new RegExp(`\\b${escapeRegExp(tokenGetter.name)}\\s*\\(`).test(body);
      const directEpochRead = new RegExp(`\\b${escapeRegExp(epochGetter.name)}\\s*\\(`).test(body);
      const directPrefRead = new RegExp(`preferences\\.getString\\(\\s*${escapeRegExp(tokenKeyConst)}\\b`).test(body);
      const headerSet = /\.header\("Authorization"/.test(original.slice(interceptorFn.bodyStart, interceptorFn.bodyEnd));
      const pass =
        tagM !== null &&
        fallbackFn === snapshotFn.name &&
        usesSnapshotField &&
        headerSet &&
        !directTokenRead &&
        !directEpochRead &&
        !directPrefRead;
      if (tagM) {
        interceptorInfo = { tagVar, fallbackFn, offset: tagOffset };
      }
      record(
        "I1",
        name,
        pass,
        pass
          ? `${at(tagOffset)}: val ${tagVar} = request.tag(TokenSnapshot::class.java) ?: ${fallbackFn}(); Authorization uses ${tagVar}.${tokenField}; no direct ${tokenGetter.name}()/${epochGetter.name}()/token-pref read`
          : `${at(tagOffset)}: ${SHAPE} (tag=${!!tagM}, fallbackIsSnapshot=${fallbackFn === snapshotFn.name}, usesSnapshotField=${usesSnapshotField}, headerSet=${headerSet}, directTokenRead=${directTokenRead}, directEpochRead=${directEpochRead}, directPrefRead=${directPrefRead})`,
        at(tagOffset),
      );
    }
  }

  // ---- R1: five summary branches and texts unchanged -------------------------------------
  {
    const summaryFn = fn("tokenSummary");
    const missing = resolveStringConst(constants, "TOKEN_SUMMARY_MISSING");
    const neutral = resolveStringConst(constants, "TOKEN_SUMMARY_NEUTRAL");
    const summaryOrig = summaryFn ? original.slice(summaryFn.bodyStart, summaryFn.bodyEnd) : "";
    const textsOk =
      missing === "Вставьте Bearer-токен аккаунта animelib.org для доступа к дорожкам Animelib" &&
      neutral === "Токен сохранён. Доступ пока не подтверждён" &&
      summaryOrig.includes("с этим токеном были доступны дорожки Animelib") &&
      summaryOrig.includes("Animelib отклонил токен. Обновите токен") &&
      summaryOrig.includes("защита сайта заблокировала запрос к Animelib. Повторите позже");
    record(
      "R1",
      "five summary branches and their texts unchanged (missing / neutral / confirmed / rejected / blocked)",
      summaryFn !== null && textsOk,
      summaryFn && textsOk
        ? `${at(summaryFn.declStart)}: tokenSummary() keeps 5 branches: ${JSON.stringify(missing)}; ${JSON.stringify(neutral)}; confirmed/rejected/blocked texts intact`
        : `${at(summaryFn ? summaryFn.declStart : 0)}: ${SHAPE} (tokenSummary found=${!!summaryFn}, textsOk=${textsOk})`,
      at(summaryFn ? summaryFn.declStart : 0),
    );
  }

  // ---- simulations ------------------------------------------------------------------------
  const epochReaderName = epochGetter.name;
  function evalGuard(op, snapshotEpoch, currentEpoch) {
    if (op === "!=") return snapshotEpoch !== currentEpoch;
    if (op === "==") return snapshotEpoch === currentEpoch;
    return null;
  }
  function makeEnvironment() {
    const prefs = new Map();
    prefs.set(tokenKey, "");
    prefs.set(epochKey, 0);
    const fakeFingerprints = new Map();
    function fakeFingerprint(token) {
      if (!fakeFingerprints.has(token)) fakeFingerprints.set(token, `fp(${token})`);
      return fakeFingerprints.get(token);
    }
    function saveToken(value) {
      // AndroidX Preference persists the token after the change listener returns; the listener
      // calls reset, which advances the epoch by the extracted delta and applies reset rules.
      prefs.set(tokenKey, value);
      prefs.set(epochKey, prefs.get(epochKey) + epochDelta);
      if (value === "") {
        prefs.delete(stateKey);
        prefs.delete(timeKey);
        prefs.delete(fpKey);
      } else {
        prefs.set(stateKey, neutralValue);
        prefs.set(timeKey, 0);
        prefs.set(fpKey, fakeFingerprint(value));
      }
    }
    function snapshot() {
      return { [tokenField]: prefs.get(tokenKey), [epochField]: prefs.get(epochKey) };
    }
    function applyObservation(snapshotObj, state, now) {
      // recordTokenObservation writes state/time/fp only when its epoch guard does not return.
      const op = observerOps.recordTokenObservation ? observerOps.recordTokenObservation.op : null;
      if (op === null) return false;
      if (evalGuard(op, snapshotObj[epochField], prefs.get(epochKey))) return false;
      if (snapshotObj[tokenField] === "") return false;
      prefs.set(stateKey, state);
      prefs.set(timeKey, now);
      prefs.set(fpKey, fakeFingerprint(snapshotObj[tokenField]));
      return true;
    }
    return { prefs, saveToken, snapshot, applyObservation };
  }

  {
    const env = makeEnvironment();
    const allObservers = observerNames.every((n) => observerOps[n] && (observerOps[n].op === "!=" || observerOps[n].op === "=="));
    if (!allObservers || !neutralValue || !snapVar) {
      record(
        "SIM1",
        "A→B→A: late response from previous revision is rejected",
        false,
        `${at(0)}: ${SHAPE} (observer ops or reset state not extracted)`,
      );
    } else {
      env.saveToken("A");
      const epoch1 = env.prefs.get(epochKey);
      const s1 = env.snapshot();
      env.saveToken("B");
      const epoch2 = env.prefs.get(epochKey);
      env.saveToken("A");
      const epoch3 = env.prefs.get(epochKey);
      const valueCoincides = s1[tokenField] === env.prefs.get(tokenKey) && s1[tokenField] === "A";
      const legacyValueCheckWouldReject = s1[tokenField] !== env.prefs.get(tokenKey);
      const droppedBy = {};
      let allDropped = true;
      for (const n of observerNames) {
        const cond = evalGuard(observerOps[n].op, s1[epochField], env.prefs.get(epochKey));
        droppedBy[n] = cond === true;
        if (cond !== true) allDropped = false;
      }
      const stateAfterLate = env.prefs.get(stateKey);
      const timeAfterLate = env.prefs.get(timeKey);
      const epochsMonotonic = epoch1 === epochDelta && epoch2 === 2 * epochDelta && epoch3 === 3 * epochDelta;
      const pass =
        valueCoincides &&
        !legacyValueCheckWouldReject &&
        epochsMonotonic &&
        allDropped &&
        stateAfterLate === neutralValue &&
        timeAfterLate === 0;
      record(
        "SIM1",
        "A→B→A: late response from previous revision is rejected despite token value A == A",
        pass,
        pass
          ? `${at(observerOps.observeEpisodeResponse.offset)}: epochs ${epoch1}→${epoch2}→${epoch3}; snapshot={${tokenField}="${s1[tokenField]}", ${epochField}=${s1[epochField]}}; current={${tokenField}="${env.prefs.get(tokenKey)}", ${epochField}=${env.prefs.get(epochKey)}}; value check would pass (legacy bug) but epoch check drops in all 3 observers ${JSON.stringify(droppedBy)}; state stays ${JSON.stringify(stateAfterLate)}, time=${timeAfterLate}`
          : `${at(observerOps.observeEpisodeResponse.offset)}: FAILED valueCoincides=${valueCoincides}, epochsMonotonic=${epochsMonotonic} (${epoch1},${epoch2},${epoch3}), droppedBy=${JSON.stringify(droppedBy)}, stateAfterLate=${JSON.stringify(stateAfterLate)}, timeAfterLate=${timeAfterLate}`,
        at(observerOps.observeEpisodeResponse.offset),
      );
    }
  }

  {
    const env = makeEnvironment();
    const allObservers = observerNames.every((n) => observerOps[n] && (observerOps[n].op === "!=" || observerOps[n].op === "=="));
    if (!allObservers || !neutralValue) {
      record("SIM2", "current-revision response is accepted", false, `${at(0)}: ${SHAPE} (observer ops not extracted)`);
    } else {
      env.saveToken("A");
      const fresh = env.snapshot();
      const droppedBy = {};
      let anyDropped = false;
      for (const n of observerNames) {
        const cond = evalGuard(observerOps[n].op, fresh[epochField], env.prefs.get(epochKey));
        droppedBy[n] = cond === true;
        if (cond !== false) anyDropped = true;
      }
      const confirmedState = resolveStringConst(constants, "STATE_CONFIRMED") ?? "confirmed";
      const applied = env.applyObservation(fresh, confirmedState, 123456);
      const pass =
        !anyDropped &&
        applied &&
        env.prefs.get(stateKey) === confirmedState &&
        env.prefs.get(timeKey) === 123456 &&
        env.prefs.get(fpKey) === `fp(A)`;
      record(
        "SIM2",
        "current-revision response is accepted and recorded (positive control)",
        pass,
        pass
          ? `${at(observerOps.observeEpisodeResponse.offset)}: snapshot epoch=${fresh[epochField]} == current epoch=${env.prefs.get(epochKey)}; not dropped ${JSON.stringify(droppedBy)}; recorded state="${env.prefs.get(stateKey)}", time=${env.prefs.get(timeKey)}, fp="${env.prefs.get(fpKey)}"`
          : `${at(observerOps.observeEpisodeResponse.offset)}: FAILED droppedBy=${JSON.stringify(droppedBy)}, applied=${applied}, state=${env.prefs.get(stateKey)}, time=${env.prefs.get(timeKey)}`,
        at(observerOps.observeEpisodeResponse.offset),
      );
    }
  }

  {
    // Interceptor semantics: tagged request uses the tag snapshot token; untagged takes a fresh snapshot.
    const tagOffset = interceptorInfo ? interceptorInfo.offset : 0;
    if (!interceptorInfo || !snapVar) {
      record("SIM3", "interceptor uses tagged snapshot token, not rebuilt current value", false, `${at(tagOffset)}: ${SHAPE} (interceptor tag pattern not extracted)`);
    } else {
      const env = makeEnvironment();
      env.saveToken("A");
      const taggedSnapshot = env.snapshot();
      env.saveToken("B");
      // Extracted interceptor pattern: `request.tag(TokenSnapshot::class.java) ?: snapshotFn()` then `.tokenField`.
      // A tagged request therefore does NOT consult the preference again.
      const tokenForTagged = taggedSnapshot[tokenField];
      const untaggedFresh = env.snapshot()[tokenField];
      const pass =
        tokenForTagged === "A" &&
        env.prefs.get(tokenKey) === "B" &&
        tokenForTagged !== env.prefs.get(tokenKey) &&
        untaggedFresh === "B";
      record(
        "SIM3",
        "interceptor uses tagged snapshot token (A) even after preference changed to B; untagged request takes fresh snapshot",
        pass,
        pass
          ? `${at(interceptorInfo.offset)}: tagged request carries ${interceptorInfo.tagVar}.${tokenField}="${tokenForTagged}" while pref=${tokenKey} is "${env.prefs.get(tokenKey)}"; untagged fallback snapshot token="${untaggedFresh}"`
          : `${at(interceptorInfo.offset)}: FAILED tokenForTagged=${JSON.stringify(tokenForTagged)}, pref=${JSON.stringify(env.prefs.get(tokenKey))}, untaggedFresh=${JSON.stringify(untaggedFresh)}`,
        at(interceptorInfo.offset),
      );
    }
  }

  {
    const env = makeEnvironment();
    env.saveToken("A");
    const e1 = env.prefs.get(epochKey);
    env.saveToken("A"); // re-save same value is still a new revision
    const e2 = env.prefs.get(epochKey);
    env.saveToken("");
    const e3 = env.prefs.get(epochKey);
    const clearedState = env.prefs.get(stateKey);
    env.saveToken("B");
    const e4 = env.prefs.get(epochKey);
    const pass =
      resetRulesOk &&
      e1 === epochDelta &&
      e2 === 2 * epochDelta &&
      e3 === 3 * epochDelta &&
      e4 === 4 * epochDelta &&
      clearedState === undefined &&
      env.prefs.get(tokenKey) === "B";
    record(
      "SIM4",
      "epoch is monotonic across save, replace, re-save and clear; clear removes state",
      pass,
      pass
        ? `${at(resetInfo.call.start)}: save A→${e1}, re-save A→${e2}, clear→${e3} (state removed), save B→${e4}; delta=${epochDelta}`
        : `${at(resetInfo.call.start)}: FAILED resetRulesOk=${resetRulesOk}, epochs=${e1},${e2},${e3},${e4}, clearedState=${JSON.stringify(clearedState)}`,
      at(resetInfo.call.start),
    );
  }

  printAndExit();
}

function printAndExit() {
  console.log("Token-epoch guard: deterministic offline source-level regression test");
  console.log("Runner: deno run --allow-read tools/token_epoch.mjs");
  console.log(`Source: ${ANIMELIB_PATH}`);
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
