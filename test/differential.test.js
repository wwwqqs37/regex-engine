"use strict";

// 差分测试：本引擎 vs 原生 RegExp。
// 语料里的每个模式都必须在两边都能编译；只要两边都接受，结果就必须完全一致。
// 故意不支持的语法单独列在 UNSUPPORTED 里，断言本引擎明确报错而不是给出错的语义。

const test = require("node:test");
const assert = require("node:assert/strict");
const { Regex, toComparable } = require("../src/index");

const PATTERNS = [
  "", "a", "ab", "abc", "a|b", "a|b|c", "ab|cd",
  "a*", "a+", "a?", "a{2}", "a{2,}", "a{2,4}", "a*?", "a+?", "a??", "a{1,3}?",
  ".", ".*", ".+", "a.b",
  "^", "$", "^a", "a$", "^a$", "^$", "^.*$",
  "(a)", "(a)(b)", "(a|b)", "(?:a)", "(a)\\1", "(\\w+) \\1", "(a)\\1\\1",
  "[abc]", "[^abc]", "[a-z]", "[a-zA-Z0-9_]", "[a-]", "[-a]", "[a-b-c]",
  "[a-\\d]", "[\\d-a]", "[\\]]", "[.]", "[*+?]", "[\\b]", "[^\\]]", "[]", "[^]", "[]a]",
  "\\d", "\\D", "\\w", "\\W", "\\s", "\\S", "\\d+", "\\w+\\s\\w+", "\\S+",
  "\\b", "\\B", "\\bfoo\\b", "\\Bfoo", "\\b\\w+\\b",
  "\\n", "\\t", "\\x41", "\\u0041", "\\.", "\\\\", "\\/", "\\0",
  "(?=a)", "(?!a)", "(?=a)b", "a(?!b)", "(?=(a))a", "(?!b)(a)", "(?!(\\d))(\\w)",
  "(?:(a)|b)+", "((a)|b)+", "(a*)*", "(a*)+", "(|a)*", "(?:)*", "(a|b)*c",
  "a{}", "a{1,2", "{", "}", "a{", "\\{2\\}",
];

const INPUTS = [
  "", "a", "b", "ab", "ba", "abc", "aaa", "aab", "aaab", "abab", "abcabc",
  "a\nb", "a\nb\n", "\n", " ", "a b", "  ", "foo bar", "foo foo", "xfoo",
  "123", "a1b2", "_x_", "a-b", "]", "[", "{2}", "a{}", "a{1,2", "A", "ABC",
  "abcABC", "aa\nbb", "aaa\nbbb\n", "\t", "a\tb", "c", "aaa bbb", "aabb",
];

const FLAGS = ["", "i", "m", "s", "g", "y", "im", "ms"];

const UNSUPPORTED = [
  ["(?<n>a)", ""],
  ["(?<=a)", ""],
  ["(?<!a)", ""],
  ["\\p{L}", ""],
  ["\\k<n>", ""],
  ["\\u{1F600}", ""],
  ["[\\u{1F600}]", ""],
  ["a\\1", ""],
  ["\\1(a)", ""],
  ["(a)\\2(b)", ""],
  ["\\01", ""],
  ["(?=a)*", ""],
  ["a", "u"],
  ["a", "v"],
  ["a", "d"],
];

const BOTH_THROW = [
  ["{2}", ""], ["x|{2}", ""], ["a{2}{3}", ""], ["a**", ""], ["a?+", ""],
  ["a*?*", ""], ["*a", ""], ["a)", ""], ["(", ""], ["[a", ""],
  ["[z-a]", ""], ["a{2,1}", ""], ["^*", ""], ["$*", ""], ["\\", ""],
  ["a", "gg"], ["a", "z"],
];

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

test("语料里的模式在两边都能编译", () => {
  for (const pattern of PATTERNS) {
    for (const flags of FLAGS) {
      assert.doesNotThrow(() => new Regex(pattern, flags), `本引擎拒绝 /${pattern}/${flags}`);
      assert.doesNotThrow(() => new RegExp(pattern, flags), `原生拒绝 /${pattern}/${flags}`);
    }
  }
});

test("exec 结果与原生完全一致", () => {
  let compared = 0;
  let skipped = 0;
  const mismatches = [];

  for (const pattern of PATTERNS) {
    for (const flags of FLAGS) {
      const mine = new Regex(pattern, flags);
      for (const input of INPUTS) {
        let actual;
        try {
          actual = toComparable(mine.exec(input), input);
        } catch (error) {
          if (error instanceof RangeError) {
            skipped += 1; // 撞上步数上限，不参与比较
            continue;
          }
          throw error;
        }
        const expected = nativeExec(pattern, flags, input);
        compared += 1;
        try {
          assert.deepStrictEqual(actual, expected);
        } catch (_error) {
          mismatches.push(`/${pattern}/${flags} on ${JSON.stringify(input)}\n    本引擎 ${JSON.stringify(actual)}\n    原生   ${JSON.stringify(expected)}`);
        }
      }
    }
  }

  assert.equal(mismatches.length, 0, `共 ${mismatches.length} 处不一致（前 10 条）：\n${mismatches.slice(0, 10).join("\n")}`);
  assert.ok(compared > 10000, `比较次数太少：${compared}`);
  assert.equal(skipped, 0, `有 ${skipped} 次撞上步数上限，说明语料里有灾难性回溯`);
});

test("matchAll 结果与原生完全一致（仅 g）", () => {
  const mismatches = [];
  let compared = 0;

  for (const pattern of PATTERNS) {
    for (const flags of FLAGS.filter((value) => value.includes("g"))) {
      const mine = new Regex(pattern, flags);
      for (const input of INPUTS) {
        const actual = mine.matchAll(input).map((match) => toComparable(match, input));
        const expected = nativeAll(pattern, flags, input);
        compared += 1;
        try {
          assert.deepStrictEqual(actual, expected);
        } catch (_error) {
          mismatches.push(`/${pattern}/${flags} on ${JSON.stringify(input)}\n    本引擎 ${JSON.stringify(actual)}\n    原生   ${JSON.stringify(expected)}`);
        }
      }
    }
  }

  assert.equal(mismatches.length, 0, `共 ${mismatches.length} 处不一致（前 10 条）：\n${mismatches.slice(0, 10).join("\n")}`);
  assert.ok(compared > 1000, `比较次数太少：${compared}`);
});

test("原生也拒绝的语法，两边都报错", () => {
  for (const [pattern, flags] of BOTH_THROW) {
    assert.throws(() => new Regex(pattern, flags), SyntaxError, `本引擎应该拒绝 /${pattern}/${flags}`);
    assert.throws(() => new RegExp(pattern, flags), SyntaxError, `原生应该拒绝 /${pattern}/${flags}`);
  }
});

test("故意不支持的子集：本引擎明确报错，原生接受", () => {
  for (const [pattern, flags] of UNSUPPORTED) {
    assert.throws(() => new Regex(pattern, flags), SyntaxError, `本引擎应该拒绝 /${pattern}/${flags}`);
    assert.doesNotThrow(() => new RegExp(pattern, flags), `原生应该接受 /${pattern}/${flags}`);
  }
});

test("非 ASCII 输入（不带 i，避免 Unicode 大小写折叠的差异）", () => {
  const cases = [
    ["中文", "", "写中文"],
    [".", "", "中"],
    ["\\w+", "", "中文abc"],
    ["[^a]", "", "中"],
    ["(中)(文)", "", "写中文"],
    ["\\u4e2d", "", "中文"],
  ];
  for (const [pattern, flags, input] of cases) {
    const actual = toComparable(new Regex(pattern, flags).exec(input), input);
    const expected = nativeExec(pattern, flags, input);
    assert.deepStrictEqual(actual, expected, `/${pattern}/${flags} on ${JSON.stringify(input)}`);
  }
});
