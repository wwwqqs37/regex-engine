"use strict";

// 回溯匹配器：用「匹配位置 + 续延函数」的写法，天然支持反向引用、断言和回溯。
// cont(pos) 返回 true 表示后续全部匹配成功；返回 false 则回溯到上一个选择点。

const { LINE_TERMINATORS } = require("./parser");

const WORD = /[A-Za-z0-9_]/;

function isWordChar(char) {
  return char !== undefined && WORD.test(char);
}

function isLineTerminator(char) {
  return char !== undefined && LINE_TERMINATORS.includes(char);
}

function classItemMatches(item, code) {
  if (item.kind === "range") return code >= item.from && code <= item.to;
  switch (item.name) {
    case "d": return code >= 48 && code <= 57;
    case "D": return !(code >= 48 && code <= 57);
    case "w": return WORD.test(String.fromCharCode(code));
    case "W": return !WORD.test(String.fromCharCode(code));
    case "s": return /\s/.test(String.fromCharCode(code));
    case "S": return !/\s/.test(String.fromCharCode(code));
    default: return false;
  }
}

/** 收集一棵子树里的所有捕获组下标（量词每次迭代开始前要把它们清空）。 */
function groupsIn(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type === "Group" && node.index > 0) out.push(node.index);
  if (node.body) groupsIn(node.body, out);
  if (node.items) for (const item of node.items) groupsIn(item, out);
  if (node.branches) for (const branch of node.branches) groupsIn(branch, out);
  return out;
}

class Matcher {
  constructor(ast, groupCount, flags = {}, { budget = 2000000 } = {}) {
    this.ast = ast;
    this.groupCount = groupCount;
    this.ignoreCase = Boolean(flags.ignoreCase);
    this.multiline = Boolean(flags.multiline);
    this.dotAll = Boolean(flags.dotAll);
    this.sticky = Boolean(flags.sticky);
    // 多行模式下 ^ 可以匹配行首，所以只有单行模式才能把扫描范围收窄到起始位置
    this.anchoredAtStart = !this.multiline && this.startsWithAnchor(ast);
    this.input = "";
    this.captures = [];
    this.budget = budget;
    this.steps = 0;
  }

  /** 整个模式以 ^ 开头且没有顶层分支时，只需从 0 位置尝试。 */
  startsWithAnchor(node) {
    if (node.type === "Anchor") return node.kind === "^";
    if (node.type === "Seq") return node.items.length > 0 && this.startsWithAnchor(node.items[0]);
    if (node.type === "Group") return this.startsWithAnchor(node.body);
    return false;
  }

  snapshot() {
    return this.captures.slice();
  }

  restore(snapshot) {
    this.captures = snapshot;
  }

  exec(input, startIndex = 0) {
    this.input = input;
    this.steps = 0;
    const last = this.sticky || this.anchoredAtStart ? startIndex : input.length;
    for (let start = startIndex; start <= last; start += 1) {
      this.captures = new Array(this.groupCount + 1).fill(undefined);
      let end = -1;
      const matched = this.match(this.ast, start, (position) => {
        end = position;
        return true;
      });
      if (matched) {
        return {
          index: start,
          end,
          // 下标 0 是整段匹配（这里不用），对外只给 1..n 的捕获组，与 match.slice(1) 对齐
          captures: this.captures.slice(1).map((range) => (range ? [range[0], range[1]] : undefined)),
        };
      }
    }
    return null;
  }

  match(node, pos, cont) {
    if (++this.steps > this.budget) throw new RangeError(`超出步数上限 ${this.budget}（可能是灾难性回溯）`);
    switch (node.type) {
      case "Empty":
        return cont(pos);

      case "Char": {
        const char = this.input[pos];
        if (char === undefined) return false;
        if (!this.charEquals(char, node.value)) return false;
        return cont(pos + 1);
      }

      case "Any": {
        const char = this.input[pos];
        if (char === undefined) return false;
        if (!this.dotAll && isLineTerminator(char)) return false;
        return cont(pos + 1);
      }

      case "Class": {
        const char = this.input[pos];
        if (char === undefined) return false;
        if (!this.classMatches(node.name, char)) return false;
        return cont(pos + 1);
      }

      case "CharClass": {
        const char = this.input[pos];
        if (char === undefined) return false;
        if (!this.charClassMatches(node, char)) return false;
        return cont(pos + 1);
      }

      case "Anchor":
        return this.anchorMatches(node.kind, pos) ? cont(pos) : false;

      case "Seq": {
        const items = node.items;
        const walk = (index, position) => {
          if (index === items.length) return cont(position);
          return this.match(items[index], position, (next) => walk(index + 1, next));
        };
        return walk(0, pos);
      }

      case "Alt": {
        for (const branch of node.branches) {
          const before = this.snapshot();
          if (this.match(branch, pos, cont)) return true;
          this.restore(before);
        }
        return false;
      }

      case "Group": {
        if (node.index < 0) return this.match(node.body, pos, cont);
        const before = this.snapshot();
        const result = this.match(node.body, pos, (next) => {
          const saved = this.captures[node.index];
          this.captures[node.index] = [pos, next];
          if (cont(next)) return true;
          this.captures[node.index] = saved;
          return false;
        });
        if (!result) this.restore(before);
        return result;
      }

      case "Repeat":
        return this.matchRepeat(node, pos, cont);

      case "Backref": {
        const range = this.captures[node.index];
        if (!range) return cont(pos); // 未参与的分组匹配空串
        const expected = this.input.slice(range[0], range[1]);
        const actual = this.input.slice(pos, pos + expected.length);
        if (actual.length !== expected.length) return false;
        if (!this.ignoreCase) return actual === expected ? cont(pos + expected.length) : false;
        if (actual.toLowerCase() !== expected.toLowerCase()) return false;
        return cont(pos + expected.length);
      }

      case "Look": {
        const before = this.snapshot();
        const inner = this.match(node.body, pos, () => true);
        if (inner === !node.negate) {
          if (node.negate) this.restore(before);
          return cont(pos);
        }
        this.restore(before);
        return false;
      }

      default:
        throw new Error(`未知节点类型：${node.type}`);
    }
  }

  matchRepeat(node, pos, cont) {
    const { body, min, max, greedy } = node;
    const inner = node.groups || (node.groups = groupsIn(body));

    const iterate = (count, position) => {
      const tryOnce = (allowEmpty) => {
        const before = this.snapshot();
        // ES 语义：量词每次迭代开始前，把原子内部的捕获组重置为未参与
        for (const index of inner) this.captures[index] = undefined;
        if (
          this.match(body, position, (next) => {
            // 达到下限后，零宽推进会被当成无限循环，必须停
            if (!allowEmpty && next === position) return false;
            return iterate(count + 1, next);
          })
        ) {
          return true;
        }
        this.restore(before);
        return false;
      };

      // 还没到下限：允许零宽匹配（次数有界，不会死循环）
      if (count < min) return tryOnce(true);
      if (greedy) {
        if (count < max && tryOnce(false)) return true;
        return cont(position);
      }
      if (cont(position)) return true;
      return count < max && tryOnce(false);
    };

    return iterate(0, pos);
  }

  charEquals(actual, expected) {
    if (actual === expected) return true;
    if (!this.ignoreCase) return false;
    return actual.toUpperCase() === expected.toUpperCase();
  }

  classMatches(name, char) {
    const code = char.codePointAt(0);
    if (this.ignoreCase) {
      for (const variant of [char, char.toUpperCase(), char.toLowerCase()]) {
        if (classItemMatches({ kind: "class", name }, variant.codePointAt(0))) return true;
      }
      return false;
    }
    return classItemMatches({ kind: "class", name }, code);
  }

  charClassMatches(node, char) {
    // 忽略大小写时要先看「任一大小写变体是否落在类里」，再对整件事取反；
    // 逐个变体取反会让 [^abc] 把 'A' 判成匹配。
    const inside = (candidate) =>
      node.items.some((item) => classItemMatches(item, candidate.codePointAt(0)));
    const variants = this.ignoreCase ? [char, char.toUpperCase(), char.toLowerCase()] : [char];
    const any = variants.some(inside);
    return node.negate ? !any : any;
  }

  anchorMatches(kind, pos) {
    const input = this.input;
    if (kind === "^") {
      if (pos === 0) return true;
      return this.multiline && isLineTerminator(input[pos - 1]);
    }
    if (kind === "$") {
      if (pos === input.length) return true;
      return this.multiline && isLineTerminator(input[pos]);
    }
    const before = isWordChar(input[pos - 1]);
    const after = isWordChar(input[pos]);
    if (kind === "\\b") return before !== after;
    if (kind === "\\B") return before === after;
    return false;
  }
}

module.exports = { Matcher, isWordChar, isLineTerminator, groupsIn };
