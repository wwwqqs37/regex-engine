"use strict";

// 把正则源码解析成 AST。只支持 JS 正则的一个子集（见 README「已知限制」），
// 遇到子集之外的语法抛 SyntaxError，而不是悄悄按别的语义解释。

const LINE_TERMINATORS = "\n\r\u2028\u2029";

function syntaxError(message, position) {
  const error = new SyntaxError(`${message}（位置 ${position}）`);
  error.position = position;
  return error;
}

class Parser {
  constructor(source, flags = {}) {
    this.source = source;
    this.pos = 0;
    this.groupCount = 0;
    this.flags = flags;
  }

  peek(offset = 0) {
    return this.source[this.pos + offset];
  }

  eof() {
    return this.pos >= this.source.length;
  }

  eat(char) {
    if (this.peek() === char) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  parse() {
    const node = this.parseAlternation();
    if (!this.eof()) throw syntaxError(`多余的 ${this.peek()}`, this.pos);
    return node;
  }

  parseAlternation() {
    const branches = [this.parseSequence()];
    while (this.eat("|")) branches.push(this.parseSequence());
    return branches.length === 1 ? branches[0] : { type: "Alt", branches };
  }

  parseSequence() {
    const items = [];
    while (!this.eof() && this.peek() !== "|" && this.peek() !== ")") {
      items.push(this.parseTerm());
    }
    if (items.length === 0) return { type: "Empty" };
    if (items.length === 1) return items[0];
    return { type: "Seq", items };
  }

  parseTerm() {
    const atom = this.parseAtom();
    return this.parseQuantifier(atom);
  }

  parseAtom() {
    const char = this.peek();
    const start = this.pos;

    if (char === "(") return this.parseGroup();
    if (char === "[") return this.parseClass();
    if (char === ".") {
      this.pos += 1;
      return { type: "Any" };
    }
    if (char === "^") {
      this.pos += 1;
      return { type: "Anchor", kind: "^" };
    }
    if (char === "$") {
      this.pos += 1;
      return { type: "Anchor", kind: "$" };
    }
    if (char === "\\") return this.parseEscapeAtom();
    if (char === "*" || char === "+" || char === "?") {
      throw syntaxError("没有可重复的内容", start);
    }
    if (char === ")") throw syntaxError("多余的 )", start);
    // 合法量词前面必须有东西可重复；Annex B 只把「不合法」的 {…} 当字面量。
    if (char === "{" && this.tryParseBraces(true)) {
      throw syntaxError("没有可重复的内容", start);
    }

    this.pos += 1;
    return { type: "Char", value: char };
  }

  parseGroup() {
    const start = this.pos;
    this.pos += 1; // 吃掉 (

    if (this.peek() === "?") {
      const next = this.peek(1);
      if (next === ":") {
        this.pos += 2;
        const body = this.parseAlternation();
        if (!this.eat(")")) throw syntaxError("缺少 )", this.pos);
        return { type: "Group", index: -1, body };
      }
      if (next === "=" || next === "!") {
        this.pos += 2;
        const body = this.parseAlternation();
        if (!this.eat(")")) throw syntaxError("缺少 )", this.pos);
        return { type: "Look", negate: next === "!", body };
      }
      if (next === "<") throw syntaxError("不支持命名分组与后行断言", start);
      throw syntaxError(`不支持的分组语法 (?${next}`, start);
    }

    this.groupCount += 1;
    const index = this.groupCount;
    const body = this.parseAlternation();
    if (!this.eat(")")) throw syntaxError("缺少 )", this.pos);
    return { type: "Group", index, body };
  }

  parseEscapeAtom() {
    const escape = this.parseEscape();
    if (escape.type === "Backref") return escape;
    if (escape.type === "Anchor") return escape;
    if (escape.type === "Class") return escape;
    // 超出 BMP 的转义是代理对，拆成两个 Char 才和 JS 的 UTF-16 语义一致
    if (escape.value.length > 1) {
      return { type: "Seq", items: [...escape.value].map((unit) => ({ type: "Char", value: unit })) };
    }
    return { type: "Char", value: escape.value };
  }

  /** 解析一个 \x 转义。 */
  parseEscape() {
    const start = this.pos;
    this.pos += 1; // 吃掉 \
    if (this.eof()) throw syntaxError("以 \\ 结尾", start);
    const char = this.source[this.pos];

    if ("dDwWsS".includes(char) && char !== undefined) {
      this.pos += 1;
      return { type: "Class", name: char };
    }
    if (char === "b" || char === "B") {
      this.pos += 1;
      return { type: "Anchor", kind: char === "b" ? "\\b" : "\\B" };
    }
    if (char >= "1" && char <= "9") {
      let digits = "";
      while (!this.eof() && /[0-9]/.test(this.peek())) digits += this.source[this.pos++];
      const index = Number(digits);
      if (index > this.groupCount) throw syntaxError(`反向引用 \\${index} 没有对应的分组`, start);
      return { type: "Backref", index };
    }
    if (char === "p" || char === "P") throw syntaxError("不支持 Unicode 属性转义", start);
    if (char === "k") throw syntaxError("不支持命名反向引用", start);

    return { type: "Char", value: this.parseEscapeChar(start) };
  }

  parseEscapeChar(start) {
    const char = this.source[this.pos];
    if (char === "n") { this.pos += 1; return "\n"; }
    if (char === "r") { this.pos += 1; return "\r"; }
    if (char === "t") { this.pos += 1; return "\t"; }
    if (char === "f") { this.pos += 1; return "\f"; }
    if (char === "v") { this.pos += 1; return "\v"; }
    if (char === "0") {
      // \0 后面跟数字就是 Annex B 的八进制转义，本引擎不支持，直接拒绝
      const next = this.peek(1);
      if (next !== undefined && /[0-9]/.test(next)) throw syntaxError("不支持八进制转义", start);
      this.pos += 1;
      return "\0";
    }
    if (char === "x") return this.parseHex(start, 2);
    if (char === "u") {
      if (this.peek(1) === "{") return this.parseUnicodeBraced(start);
      return this.parseHex(start, 4);
    }
    this.pos += 1;
    return char;
  }

  parseHex(start, digits) {
    const text = this.source.slice(this.pos + 1, this.pos + 1 + digits);
    if (text.length !== digits || !/^[0-9a-fA-F]+$/.test(text)) {
      throw syntaxError(`\\${this.source[this.pos]} 需要 ${digits} 位十六进制数字`, start);
    }
    this.pos += 1 + digits;
    return String.fromCharCode(parseInt(text, 16));
  }

  parseUnicodeBraced(start) {
    // 非 u 模式下 V8 根本不把 \u{…} 当码点转义（/\u{1F600}/.test("😀") 为 false），
    // 而本引擎不支持 u 模式，所以直接拒绝，而不是给出一个看起来对、其实错的语义。
    throw syntaxError("不支持 \\u{…}（需要 u 模式）", start);
  }

  parseClass() {
    const start = this.pos;
    this.pos += 1; // 吃掉 [
    const negate = this.eat("^");
    const items = [];

    for (;;) {
      if (this.eof()) throw syntaxError("字符类缺少 ]", start);
      if (this.peek() === "]") break;

      const first = this.parseClassAtom();
      if (
        first.type === "Char"
        && this.peek() === "-"
        && this.peek(1) !== undefined
        && this.peek(1) !== "]"
      ) {
        this.pos += 1; // 吃掉 -
        const second = this.parseClassAtom();
        if (second.type !== "Char") {
          // 范围端点不是单字符时，V8 把 - 当字面量：[a-\d] = a、-、\d
          items.push({ kind: "range", from: first.value.codePointAt(0), to: first.value.codePointAt(0) });
          items.push({ kind: "range", from: 0x2d, to: 0x2d });
          items.push(second);
          continue;
        }
        if (second.value.codePointAt(0) < first.value.codePointAt(0)) {
          throw syntaxError("字符类范围颠倒", start);
        }
        items.push({ kind: "range", from: first.value.codePointAt(0), to: second.value.codePointAt(0) });
      } else {
        items.push(first.type === "Char"
          ? { kind: "range", from: first.value.codePointAt(0), to: first.value.codePointAt(0) }
          : first);
      }
    }
    this.pos += 1; // 吃掉 ]
    // 空字符类在 JS 里是合法的：[] 永不匹配，[^] 匹配任意字符（含换行）
    return { type: "CharClass", negate, items };
  }

  parseClassAtom() {
    const char = this.peek();
    if (char === "\\") {
      const start = this.pos;
      const escape = this.parseEscape();
      if (escape.type === "Class") return escape;
      if (escape.type === "Anchor") return { type: "Char", value: "\b" }; // 类里的 \b 是退格
      if (escape.type === "Backref") throw syntaxError("字符类里不能有反向引用", start);
      if (escape.value.length > 1) throw syntaxError("字符类里不支持超出 BMP 的转义", start);
      return { type: "Char", value: escape.value };
    }
    this.pos += 1;
    return { type: "Char", value: char };
  }

  parseQuantifier(atom) {
    const start = this.pos;
    const char = this.peek();
    let min;
    let max;

    if (char === "*") { this.pos += 1; min = 0; max = Infinity; }
    else if (char === "+") { this.pos += 1; min = 1; max = Infinity; }
    else if (char === "?") { this.pos += 1; min = 0; max = 1; }
    else if (char === "{") {
      const bounds = this.tryParseBraces();
      if (!bounds) return atom; // 不是合法量词，按字面量处理
      min = bounds.min;
      max = bounds.max;
    } else {
      return atom;
    }

    if (atom.type === "Anchor" || atom.type === "Empty") {
      throw syntaxError("锚点与空匹配不能被量词修饰", start);
    }
    if (atom.type === "Look") throw syntaxError("断言不能被量词修饰", start);

    const greedy = !this.eat("?");
    const next = this.peek();
    if (next === "*" || next === "+" || next === "?" || (next === "{" && this.tryParseBraces(true))) {
      throw syntaxError("不能直接嵌套量词", this.pos);
    }
    return { type: "Repeat", body: atom, min, max, greedy };
  }

  /** 尝试解析 {n} / {n,} / {n,m}；peekOnly 时不移动游标。 */
  tryParseBraces(peekOnly = false) {
    if (this.peek() !== "{") return null;
    const rest = this.source.slice(this.pos);
    const match = /^\{(\d+)(,(\d*))?\}/.exec(rest);
    if (!match) return null;
    const min = Number(match[1]);
    const max = match[2] === undefined ? min : (match[3] === "" ? Infinity : Number(match[3]));
    if (max < min) throw syntaxError("量词上界小于下界", this.pos);
    if (!peekOnly) this.pos += match[0].length;
    return { min, max };
  }
}

function parse(source, flags = {}) {
  const parser = new Parser(source, flags);
  const ast = parser.parse();
  return { ast, groupCount: parser.groupCount };
}

module.exports = { Parser, parse, syntaxError, LINE_TERMINATORS };
