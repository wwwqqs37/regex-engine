"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../src/parser");

test("单个字符与序列", () => {
  assert.deepEqual(parse("a").ast, { type: "Char", value: "a" });
  assert.deepEqual(parse("ab").ast, {
    type: "Seq",
    items: [{ type: "Char", value: "a" }, { type: "Char", value: "b" }],
  });
  assert.deepEqual(parse("").ast, { type: "Empty" });
});

test("分支", () => {
  const { ast } = parse("a|b|c");
  assert.equal(ast.type, "Alt");
  assert.equal(ast.branches.length, 3);
});

test("量词：范围与贪婪", () => {
  assert.deepEqual(parse("a*").ast, { type: "Repeat", body: { type: "Char", value: "a" }, min: 0, max: Infinity, greedy: true });
  assert.deepEqual(parse("a+").ast.min, 1);
  assert.deepEqual(parse("a?").ast.max, 1);
  assert.deepEqual(parse("a{2}").ast, { type: "Repeat", body: { type: "Char", value: "a" }, min: 2, max: 2, greedy: true });
  assert.equal(parse("a{2,}").ast.max, Infinity);
  assert.equal(parse("a{2,4}").ast.max, 4);
  assert.equal(parse("a*?").ast.greedy, false);
  assert.equal(parse("a{1,3}?").ast.greedy, false);
});

test("不合法的 {…} 按字面量处理（Annex B）", () => {
  const { ast } = parse("a{}");
  assert.deepEqual(ast.items.map((item) => item.value), ["a", "{", "}"]);
  assert.deepEqual(parse("a{1,2").ast.items.map((item) => item.value), ["a", "{", "1", ",", "2"]);
});

test("分组：捕获、非捕获、断言", () => {
  const captured = parse("(a)");
  assert.equal(captured.groupCount, 1);
  assert.deepEqual(captured.ast, { type: "Group", index: 1, body: { type: "Char", value: "a" } });

  const plain = parse("(?:a)");
  assert.equal(plain.groupCount, 0);
  assert.equal(plain.ast.index, -1);

  assert.deepEqual(parse("(?=a)").ast, { type: "Look", negate: false, body: { type: "Char", value: "a" } });
  assert.equal(parse("(?!a)").ast.negate, true);
  assert.equal(parse("(a)(b)").groupCount, 2);
});

test("字符类", () => {
  assert.deepEqual(parse("[a-z]").ast.items, [{ kind: "range", from: 97, to: 122 }]);
  assert.equal(parse("[^a]").ast.negate, true);
  assert.deepEqual(parse("[a-]").ast.items, [
    { kind: "range", from: 97, to: 97 },
    { kind: "range", from: 45, to: 45 },
  ]);
  // 范围端点不是单字符时 - 当字面量：[a-\d] = a、-、\d
  assert.deepEqual(parse("[a-\\d]").ast.items, [
    { kind: "range", from: 97, to: 97 },
    { kind: "range", from: 45, to: 45 },
    { type: "Class", name: "d" },
  ]);
  // 空字符类合法：[] 永不匹配，[^] 匹配任意字符
  assert.deepEqual(parse("[]").ast.items, []);
  assert.equal(parse("[^]").ast.negate, true);
  // 类里的 \b 是退格
  assert.deepEqual(parse("[\\b]").ast.items, [{ kind: "range", from: 8, to: 8 }]);
});

test("转义", () => {
  assert.deepEqual(parse("\\d").ast, { type: "Class", name: "d" });
  assert.deepEqual(parse("\\b").ast, { type: "Anchor", kind: "\\b" });
  assert.deepEqual(parse("\\B").ast, { type: "Anchor", kind: "\\B" });
  assert.deepEqual(parse("\\n").ast, { type: "Char", value: "\n" });
  assert.deepEqual(parse("\\x41").ast, { type: "Char", value: "A" });
  assert.deepEqual(parse("\\u0041").ast, { type: "Char", value: "A" });
  assert.deepEqual(parse("\\.").ast, { type: "Char", value: "." });
  assert.deepEqual(parse("\\\\").ast, { type: "Char", value: "\\" });
  assert.deepEqual(parse("\\0").ast, { type: "Char", value: "\0" });
});

test("反向引用", () => {
  const { ast } = parse("(a)\\1");
  assert.deepEqual(ast.items[1], { type: "Backref", index: 1 });
});

test("锚点", () => {
  assert.deepEqual(parse("^").ast, { type: "Anchor", kind: "^" });
  assert.deepEqual(parse("$").ast, { type: "Anchor", kind: "$" });
});

test("语法错误：原生也会拒绝的", () => {
  assert.throws(() => parse("*"), /没有可重复的内容/);
  assert.throws(() => parse("{2}"), /没有可重复的内容/);
  assert.throws(() => parse("x|{2}"), /没有可重复的内容/);
  assert.throws(() => parse("a**"), /不能直接嵌套量词/);
  assert.throws(() => parse("a?+"), /不能直接嵌套量词/);
  assert.throws(() => parse("a*?*"), /不能直接嵌套量词/);
  assert.throws(() => parse("a)"), /多余的 \)/);
  assert.throws(() => parse("("), /缺少 \)/);
  assert.throws(() => parse("[a"), /字符类缺少 \]/);
  assert.throws(() => parse("[z-a]"), /范围颠倒/);
  assert.throws(() => parse("a{2,1}"), /上界小于下界/);
  assert.throws(() => parse("^*"), /锚点与空匹配不能被量词修饰/);
  assert.throws(() => parse("$*"), /锚点与空匹配不能被量词修饰/);
  assert.throws(() => parse("\\"), /以 \\ 结尾/);
  assert.throws(() => parse("\\x4"), /需要 2 位十六进制数字/);
});

test("语法错误：故意不支持的子集（宁可报错也不给错语义）", () => {
  assert.throws(() => parse("(?<n>a)"), /不支持命名分组与后行断言/);
  assert.throws(() => parse("(?<=a)"), /不支持命名分组与后行断言/);
  assert.throws(() => parse("\\p{L}"), /不支持 Unicode 属性转义/);
  assert.throws(() => parse("\\k<n>"), /不支持命名反向引用/);
  assert.throws(() => parse("\\u{1F600}"), /不支持 \\u\{…\}/);
  assert.throws(() => parse("[\\u{1F600}]"), /不支持 \\u\{…\}/);
  assert.throws(() => parse("\\01"), /不支持八进制转义/);
  assert.throws(() => parse("a\\1"), /没有对应的分组/);
  assert.throws(() => parse("(?=a)*"), /断言不能被量词修饰/);
  assert.throws(() => parse("(a)[\\1]"), /字符类里不能有反向引用/);
});
