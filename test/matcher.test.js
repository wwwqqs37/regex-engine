"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Regex, toComparable } = require("../src/index");
const { parse } = require("../src/parser");
const { Matcher } = require("../src/matcher");

function run(pattern, flags, input) {
  return toComparable(new Regex(pattern, flags).exec(input), input);
}

test("最左匹配，贪婪优先", () => {
  assert.deepEqual(run("a+", "", "baaa"), { index: 1, end: 4, captures: [] });
  assert.deepEqual(run("a+?", "", "baaa"), { index: 1, end: 2, captures: [] });
  assert.deepEqual(run("a", "", "bbb"), null);
});

test("捕获组与反向引用", () => {
  assert.deepEqual(run("(a)(b)", "", "xab"), { index: 1, end: 3, captures: ["a", "b"] });
  assert.deepEqual(run("(\\w+) \\1", "", "foo foo"), { index: 0, end: 7, captures: ["foo"] });
  assert.deepEqual(run("(\\w+) \\1", "", "foo bar"), null);
  // 未参与的分组匹配空串
  assert.deepEqual(run("(a)|(b)", "", "b"), { index: 0, end: 1, captures: [undefined, "b"] });
});

test("量词每次迭代开始前重置内部捕获组", () => {
  // 第二次迭代走的是 b 分支，组 1 必须变回未参与
  assert.deepEqual(run("(?:(a)|b)+", "", "ab"), { index: 0, end: 2, captures: [undefined] });
  assert.deepEqual(run("((a)|b)+", "", "ab"), { index: 0, end: 2, captures: ["b", undefined] });
  assert.deepEqual(run("(?:(a)|b)+", "", "aba"), { index: 0, end: 3, captures: ["a"] });
});

test("正向断言保留捕获，负向断言不保留", () => {
  assert.deepEqual(run("(?=(a))a", "", "a"), { index: 0, end: 1, captures: ["a"] });
  assert.deepEqual(run("(?!b)(a)", "", "ab"), { index: 0, end: 1, captures: ["a"] });
  assert.deepEqual(run("(?!(\\d))a", "", "a1"), { index: 0, end: 1, captures: [undefined] });
  // 断言内部失败后必须把捕获组还原，否则会泄到后面的匹配里
  assert.deepEqual(run("(?!(\\d))(\\w)", "", "1a"), { index: 1, end: 2, captures: [undefined, "a"] });
});

test("锚点与多行", () => {
  assert.deepEqual(run("^a", "", "ba"), null);
  assert.deepEqual(run("a$", "", "a\n"), null);
  assert.deepEqual(run("^b", "m", "a\nb"), { index: 2, end: 3, captures: [] });
  assert.deepEqual(run("a$", "m", "a\nb"), { index: 0, end: 1, captures: [] });
  assert.deepEqual(run("^b", "m", "a\r\nb"), { index: 3, end: 4, captures: [] });
});

test("词边界", () => {
  assert.deepEqual(run("\\bfoo\\b", "", "a foo b"), { index: 2, end: 5, captures: [] });
  assert.deepEqual(run("\\bfoo", "", "xfoo"), null);
  assert.deepEqual(run("\\Bfoo", "", "xfoo"), { index: 1, end: 4, captures: [] });
});

test("字符类与转义类", () => {
  assert.deepEqual(run("[a-c]+", "", "xxabcx"), { index: 2, end: 5, captures: [] });
  assert.deepEqual(run("[^a-c]+", "", "abcxyz"), { index: 3, end: 6, captures: [] });
  assert.deepEqual(run("\\d+", "", "ab123"), { index: 2, end: 5, captures: [] });
  assert.deepEqual(run("\\W+", "", "ab  cd"), { index: 2, end: 4, captures: [] });
  // 空字符类：[] 永不匹配，[^] 匹配任意字符（含换行）
  assert.equal(new Regex("[]").test("a"), false);
  assert.equal(new Regex("[]a]").test("a]"), false);
  assert.equal(new Regex("[^]").test("\n"), true);
});

test("点号与 dotAll", () => {
  assert.equal(new Regex("a.b").test("a\nb"), false);
  assert.equal(new Regex("a.b", "s").test("a\nb"), true);
});

test("忽略大小写", () => {
  assert.deepEqual(run("ABC", "i", "xabc"), { index: 1, end: 4, captures: [] });
  assert.deepEqual(run("[a-z]+", "i", "ABC"), { index: 0, end: 3, captures: [] });
  assert.deepEqual(run("(a)\\1", "i", "aA"), { index: 0, end: 2, captures: ["a"] });
});

test("sticky 只在指定位置尝试", () => {
  assert.deepEqual(toComparable(new Regex("x", "y").exec("axb", 1), "axb"), { index: 1, end: 2, captures: [] });
  assert.equal(new Regex("x", "y").exec("axb", 0), null);
  assert.equal(new Regex("x", "").exec("axb", 0).index, 1);
});

test("零宽量词不会死循环", () => {
  assert.deepEqual(run("(a*)*", "", "b"), { index: 0, end: 0, captures: [undefined] });
  assert.deepEqual(run("(a*)+", "", "b"), { index: 0, end: 0, captures: [""] });
  assert.deepEqual(run("(|a)*", "", "aa"), { index: 0, end: 2, captures: ["a"] });
  assert.deepEqual(run("(?:)*", "", "x"), { index: 0, end: 0, captures: [] });
});

test("matchAll 逐个找出不重叠的匹配，空匹配要前进", () => {
  const all = new Regex("a", "g").matchAll("aaa");
  assert.deepEqual(all.map((match) => [match.index, match.end]), [[0, 1], [1, 2], [2, 3]]);

  const empty = new Regex("", "g").matchAll("ab");
  assert.deepEqual(empty.map((match) => [match.index, match.end]), [[0, 0], [1, 1], [2, 2]]);

  const withCaptures = new Regex("(\\w)(\\d)", "g").matchAll("a1b2");
  assert.deepEqual(
    withCaptures.map((match) => toComparable(match, "a1b2").captures),
    [["a", "1"], ["b", "2"]],
  );
});

test("灾难性回溯会撞上步数上限而不是挂死", () => {
  const { ast, groupCount } = parse("(a+)+b");
  const matcher = new Matcher(ast, groupCount, {}, { budget: 5000 });
  assert.throws(() => matcher.exec("a".repeat(40)), RangeError);
});
