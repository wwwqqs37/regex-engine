"use strict";

const { parse } = require("./parser");
const { Matcher } = require("./matcher");

const SUPPORTED_FLAGS = new Set(["g", "i", "m", "s", "y"]);

/** 把 flags 字符串拆成布尔开关；遇到不支持的 flag 抛 SyntaxError。 */
function normalizeFlags(flags = "") {
  const seen = new Set();
  const result = { global: false, ignoreCase: false, multiline: false, dotAll: false, sticky: false };
  for (const flag of String(flags)) {
    if (!SUPPORTED_FLAGS.has(flag)) throw new SyntaxError(`不支持的 flag：${flag}`);
    if (seen.has(flag)) throw new SyntaxError(`重复的 flag：${flag}`);
    seen.add(flag);
    if (flag === "g") result.global = true;
    else if (flag === "i") result.ignoreCase = true;
    else if (flag === "m") result.multiline = true;
    else if (flag === "s") result.dotAll = true;
    else if (flag === "y") result.sticky = true;
  }
  return result;
}

class Regex {
  constructor(source, flags = "") {
    this.source = String(source);
    this.flags = normalizeFlags(flags);
    const { ast, groupCount } = parse(this.source, this.flags);
    this.ast = ast;
    this.groupCount = groupCount;
    this.matcher = new Matcher(ast, groupCount, this.flags);
  }

  /** 返回 { index, end, captures } 或 null；captures 的元素是 [start, end] 或 undefined。 */
  exec(input, startIndex = 0) {
    return this.matcher.exec(String(input), startIndex);
  }

  test(input) {
    return this.exec(input) !== null;
  }

  /** 逐个找出所有不重叠的匹配；全局模式才有意义。 */
  matchAll(input) {
    const text = String(input);
    const results = [];
    let index = 0;
    for (;;) {
      const match = this.exec(text, index);
      if (!match) break;
      results.push(match);
      // 零宽匹配要手动前进，否则会原地死循环
      index = match.end > match.index ? match.end : match.index + 1;
      if (index > text.length) break;
      if (!this.flags.global && !this.flags.sticky) break;
    }
    return results;
  }
}

/** 与原生 RegExp 的结果做对比用的规范化：把捕获组变成字符串数组。 */
function toComparable(match, input) {
  if (!match) return null;
  return {
    index: match.index,
    end: match.end,
    captures: match.captures.map((range) => (range ? input.slice(range[0], range[1]) : undefined)),
  };
}

module.exports = { Regex, normalizeFlags, toComparable };
