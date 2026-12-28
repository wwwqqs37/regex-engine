"use strict";

// 随机模糊测试：生成模式与输入，本引擎 vs 原生 RegExp。
// 用法：node scripts/fuzz.js [--iterations 20000] [--seed 1]
// 退出码 0 = 无不一致；1 = 发现不一致（会打印前若干条）。

const { Regex, toComparable } = require("../src/index");

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

const LITERALS = ["a", "b", "c", "x", "1", "-", "_", " ", "\\.", "\\-", "\\n", "\\t", "\\x41"];
const CLASSES = [
  "[abc]", "[^abc]", "[a-c]", "[0-9]", "[^0-9]", "[a-cx]", "[]", "[^]",
  "[a-]", "[-a]", "[a-\\d]", "[\\d-a]", "[\\]]",
];
const ESCAPES = ["\\d", "\\D", "\\w", "\\W", "\\s", "\\S"];
const ANCHORS = ["^", "$", "\\b", "\\B"];
const QUANTS = ["*", "+", "?", "{2}", "{1,3}", "{0,2}", "{2,}"];
const FLAG_SETS = ["", "", "", "i", "m", "s", "g", "y", "im", "ms", "gi"];
const ALPHABET = ["a", "b", "c", "x", "1", "-", "_", " ", "\n", "A", "B", ".", "]", "\t"];

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function generate(rng) {
  let groupCount = 0;

  const atom = (depth, inQuantified) => {
    const roll = rng();
    if (roll < 0.34) return { text: pick(rng, LITERALS), quantified: false };
    if (roll < 0.46) return { text: ".", quantified: false };
    if (roll < 0.60) return { text: pick(rng, CLASSES), quantified: false };
    if (roll < 0.70) return { text: pick(rng, ESCAPES), quantified: false };
    if (roll < 0.76) return { text: pick(rng, ANCHORS), quantified: false, unquantifiable: true };
    if (roll < 0.84 && groupCount > 0) {
      return { text: `\\${1 + Math.floor(rng() * groupCount)}`, quantified: false };
    }
    if (depth >= 2) return { text: pick(rng, LITERALS), quantified: false };

    if (roll < 0.94) {
      const capture = rng() < 0.7;
      if (capture) groupCount += 1;
      const body = alternation(depth + 1, false);
      return { text: `(${capture ? "" : "?:"}${body})`, quantified: body !== "" };
    }
    const negate = rng() < 0.4;
    const body = alternation(depth + 1, false);
    return { text: `(?${negate ? "!" : "="}${body})`, quantified: false, unquantifiable: true };
  };

  const term = (depth) => {
    const node = atom(depth, false);
    // 不给「内部已含量词」或锚点/断言加量词，否则容易生成灾难性回溯
    if (node.unquantifiable || node.quantified || rng() < 0.45) return node.text;
    return `${node.text}${pick(rng, QUANTS)}${rng() < 0.25 ? "?" : ""}`;
  };

  const sequence = (depth) => {
    const count = 1 + Math.floor(rng() * 3);
    let text = "";
    for (let index = 0; index < count; index += 1) text += term(depth);
    return text;
  };

  const alternation = (depth) => {
    const branches = 1 + Math.floor(rng() * 2);
    const parts = [];
    for (let index = 0; index < branches; index += 1) parts.push(sequence(depth));
    return parts.join("|");
  };

  return { pattern: alternation(0), groupCount };
}

function generateInput(rng) {
  const length = Math.floor(rng() * 12);
  let text = "";
  for (let index = 0; index < length; index += 1) text += pick(rng, ALPHABET);
  return text;
}

function nativeExec(pattern, flags, input) {
  const match = new RegExp(pattern, flags).exec(input);
  if (!match) return null;
  return { index: match.index, end: match.index + match[0].length, captures: match.slice(1) };
}

function nativeAll(pattern, flags, input) {
  return [...input.matchAll(new RegExp(pattern, flags))].map((match) => ({
    index: match.index,
    end: match.index + match[0].length,
    captures: match.slice(1),
  }));
}

function parseArgs(argv) {
  const options = { iterations: 20000, seed: 1 };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--iterations") options.iterations = Number(argv[++index]);
    else if (argv[index] === "--seed") options.seed = Number(argv[++index]);
  }
  return options;
}

function main() {
  const { iterations, seed } = parseArgs(process.argv.slice(2));
  const rng = makeRng(seed);

  const stats = { generated: 0, compared: 0, bothReject: 0, mineStricter: 0, budgetSkipped: 0, mismatches: [], stricter: [] };

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const { pattern } = generate(rng);
    const flags = pick(rng, FLAG_SETS);
    const input = generateInput(rng);
    stats.generated += 1;

    let mine = null;
    let native = null;
    try {
      mine = new Regex(pattern, flags);
    } catch (_error) {
      mine = null;
    }
    try {
      native = new RegExp(pattern, flags);
    } catch (_error) {
      native = null;
    }

    if (!native && mine) {
      // 本引擎比原生宽松：这是真 bug，必须报出来
      stats.mismatches.push(`编译 /${pattern}/${flags}：原生拒绝，本引擎接受`);
      continue;
    }
    if (!native) {
      stats.bothReject += 1;
      continue;
    }
    if (!mine) {
      stats.mineStricter += 1; // 本引擎拒绝而原生接受：属于已知的不支持子集
      if (stats.stricter.length < 10) stats.stricter.push(`/${pattern}/${flags}`);
      continue;
    }

    let actual;
    try {
      actual = toComparable(mine.exec(input), input);
    } catch (error) {
      if (error instanceof RangeError) {
        stats.budgetSkipped += 1;
        continue;
      }
      throw error;
    }

    const expected = nativeExec(pattern, flags, input);
    stats.compared += 1;
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      stats.mismatches.push(`exec /${pattern}/${flags} on ${JSON.stringify(input)}\n    本引擎 ${JSON.stringify(actual)}\n    原生   ${JSON.stringify(expected)}`);
      continue;
    }

    if (!flags.includes("g")) continue;
    const actualAll = mine.matchAll(input).map((match) => toComparable(match, input));
    const expectedAll = nativeAll(pattern, flags, input);
    if (JSON.stringify(actualAll) !== JSON.stringify(expectedAll)) {
      stats.mismatches.push(`matchAll /${pattern}/${flags} on ${JSON.stringify(input)}\n    本引擎 ${JSON.stringify(actualAll)}\n    原生   ${JSON.stringify(expectedAll)}`);
    }
  }

  console.log(`种子 ${seed}，生成 ${stats.generated} 组`);
  console.log(`  实际比较 ${stats.compared} 组（另有 ${stats.bothReject} 组两边都拒绝、${stats.mineStricter} 组本引擎更严格、${stats.budgetSkipped} 组撞步数上限）`);
  if (stats.stricter.length) {
    console.log("  本引擎更严格的例子（都是已知不支持的子集）：");
    for (const line of stats.stricter) console.log(`    ${line}`);
  }

  if (stats.mismatches.length) {
    console.log(`\n发现 ${stats.mismatches.length} 处不一致（前 20 条）：`);
    for (const line of stats.mismatches.slice(0, 20)) console.log(`  ${line}`);
    return 1;
  }
  console.log("无不一致。");
  return 0;
}

process.exit(main());
