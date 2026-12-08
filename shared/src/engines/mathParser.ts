export class MathParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathParseError';
  }
}

export class MathEvalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathEvalError';
  }
}

export type MathAstNode =
  | { kind: 'number'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '+' | '-'; arg: MathAstNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: MathAstNode; right: MathAstNode }
  | { kind: 'call'; name: string; args: MathAstNode[] };

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

const MAX_EXPR_LENGTH = 512;
const MAX_AST_DEPTH = 64;

const FUNCTION_ARITY: Record<string, { min: number; max: number }> = {
  sin: { min: 1, max: 1 },
  cos: { min: 1, max: 1 },
  tan: { min: 1, max: 1 },
  sqrt: { min: 1, max: 1 },
  abs: { min: 1, max: 1 },
  log: { min: 1, max: 1 },
  exp: { min: 1, max: 1 },
  pow: { min: 2, max: 2 },
  min: { min: 1, max: 16 },
  max: { min: 1, max: 16 },
};

const CONSTANTS: Record<string, number> = {
  PI: Math.PI,
  E: Math.E,
};

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function tokenizeMath(expr: string): Token[] {
  const tokens: Token[] = [];
  const len = expr.length;
  let i = 0;

  while (i < len) {
    const ch = expr.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }

    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(expr.charAt(i + 1)))) {
      const start = i;
      let sawDot = ch === '.';
      i++;
      while (i < len) {
        const c = expr.charAt(i);
        if (isDigit(c)) {
          i++;
        } else if (c === '.' && !sawDot) {
          sawDot = true;
          i++;
        } else {
          break;
        }
      }
      // Scientific notation e.g. 1e-3, 2.5E4
      if (i < len && (expr.charAt(i) === 'e' || expr.charAt(i) === 'E')) {
        let expIdx = i + 1;
        if (expIdx < len && (expr.charAt(expIdx) === '+' || expr.charAt(expIdx) === '-')) {
          expIdx++;
        }
        if (expIdx < len && isDigit(expr.charAt(expIdx))) {
          i = expIdx + 1;
          while (i < len && isDigit(expr.charAt(i))) {
            i++;
          }
        }
      }
      const rawNum = expr.slice(start, i);
      const val = Number(rawNum);
      if (!Number.isFinite(val)) {
        throw new MathParseError(`Invalid numeric literal: "${rawNum}"`);
      }
      tokens.push({ type: 'number', value: val });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(expr.charAt(i))) {
        i++;
      }
      tokens.push({ type: 'ident', value: expr.slice(start, i) });
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }

    throw new MathParseError(`Unexpected character "${ch}" at position ${i}`);
  }

  return tokens;
}

class Parser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token | undefined {
    const tok = this.tokens[this.pos];
    if (tok !== undefined) this.pos++;
    return tok;
  }

  parse(): MathAstNode {
    const node = this.parseExpr(0);
    if (this.pos < this.tokens.length) {
      const extra = this.peek();
      throw new MathParseError(`Unexpected token "${extra?.type ?? 'unknown'}" near position ${this.pos}`);
    }
    return node;
  }

  private checkDepth(depth: number): void {
    if (depth > MAX_AST_DEPTH) {
      throw new MathParseError(`Expression exceeds maximum nesting depth of ${MAX_AST_DEPTH}`);
    }
  }

  private parseExpr(depth: number): MathAstNode {
    this.checkDepth(depth);
    let left = this.parseTerm(depth + 1);
    while (true) {
      const tok = this.peek();
      if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        this.consume();
        const right = this.parseTerm(depth + 1);
        left = { kind: 'binary', op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseTerm(depth: number): MathAstNode {
    this.checkDepth(depth);
    let left = this.parseUnary(depth + 1);
    while (true) {
      const tok = this.peek();
      if (tok && tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        this.consume();
        const right = this.parseUnary(depth + 1);
        left = { kind: 'binary', op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(depth: number): MathAstNode {
    this.checkDepth(depth);
    const tok = this.peek();
    if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      this.consume();
      const arg = this.parseUnary(depth + 1);
      return { kind: 'unary', op: tok.value, arg };
    }
    return this.parsePower(depth + 1);
  }

  private parsePower(depth: number): MathAstNode {
    this.checkDepth(depth);
    const base = this.parsePrimary(depth + 1);
    const tok = this.peek();
    if (tok && tok.type === 'op' && tok.value === '^') {
      this.consume();
      // Right-associative; delegates to parseUnary so 2^-3 and -x^2 work naturally
      const exponent = this.parseUnary(depth + 1);
      return { kind: 'binary', op: '^', left: base, right: exponent };
    }
    return base;
  }

  private parsePrimary(depth: number): MathAstNode {
    this.checkDepth(depth);
    const tok = this.consume();
    if (!tok) {
      throw new MathParseError('Unexpected end of expression');
    }

    if (tok.type === 'number') {
      return { kind: 'number', value: tok.value };
    }

    if (tok.type === 'lparen') {
      const inner = this.parseExpr(depth + 1);
      const closing = this.consume();
      if (!closing || closing.type !== 'rparen') {
        throw new MathParseError('Expected closing parenthesis ")"');
      }
      return inner;
    }

    if (tok.type === 'ident') {
      const next = this.peek();
      if (next && next.type === 'lparen') {
        this.consume(); // '('
        const args: MathAstNode[] = [];
        const maybeClose = this.peek();
        if (maybeClose && maybeClose.type === 'rparen') {
          this.consume();
        } else {
          while (true) {
            args.push(this.parseExpr(depth + 1));
            const sep = this.peek();
            if (sep && sep.type === 'comma') {
              this.consume();
              continue;
            }
            if (sep && sep.type === 'rparen') {
              this.consume();
              break;
            }
            throw new MathParseError(`Expected "," or ")" in call to "${tok.value}"`);
          }
        }

        const arity = FUNCTION_ARITY[tok.value];
        if (!arity) {
          throw new MathParseError(`Unknown math function "${tok.value}"`);
        }
        if (args.length < arity.min || args.length > arity.max) {
          throw new MathParseError(
            `Function "${tok.value}" expects ${arity.min === arity.max ? arity.min : `${arity.min}..${arity.max}`} argument(s), got ${args.length}`,
          );
        }
        return { kind: 'call', name: tok.value, args };
      }

      return { kind: 'var', name: tok.value };
    }

    throw new MathParseError(`Unexpected token "${tok.type}"`);
  }
}

export function parseMathExpression(expr: string): MathAstNode {
  if (typeof expr !== 'string') {
    throw new MathParseError('Expression must be a string');
  }
  const trimmed = expr.trim();
  if (trimmed.length === 0) {
    throw new MathParseError('Expression cannot be empty');
  }
  if (trimmed.length > MAX_EXPR_LENGTH) {
    throw new MathParseError(`Expression exceeds max length of ${MAX_EXPR_LENGTH} characters`);
  }
  const tokens = tokenizeMath(trimmed);
  if (tokens.length === 0) {
    throw new MathParseError('Expression contains no tokens');
  }
  return new Parser(tokens).parse();
}

function evalNode(node: MathAstNode, vars: Record<string, number>, depth: number): number {
  if (depth > MAX_AST_DEPTH) {
    throw new MathEvalError(`Evaluation depth exceeds ${MAX_AST_DEPTH}`);
  }

  let result: number;
  switch (node.kind) {
    case 'number': {
      result = node.value;
      break;
    }
    case 'var': {
      if (Object.prototype.hasOwnProperty.call(vars, node.name)) {
        const val = vars[node.name];
        if (val !== undefined) {
          result = val;
          break;
        }
      }
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, node.name)) {
        const c = CONSTANTS[node.name];
        if (c !== undefined) {
          result = c;
          break;
        }
      }
      throw new MathEvalError(`Unbound variable "${node.name}"`);
    }
    case 'unary': {
      const val = evalNode(node.arg, vars, depth + 1);
      result = node.op === '-' ? -val : val;
      break;
    }
    case 'binary': {
      const left = evalNode(node.left, vars, depth + 1);
      const right = evalNode(node.right, vars, depth + 1);
      switch (node.op) {
        case '+':
          result = left + right;
          break;
        case '-':
          result = left - right;
          break;
        case '*':
          result = left * right;
          break;
        case '/':
          if (right === 0) {
            throw new MathEvalError('Division by zero');
          }
          result = left / right;
          break;
        case '^':
          result = Math.pow(left, right);
          break;
      }
      break;
    }
    case 'call': {
      const evaluatedArgs = node.args.map((arg) => evalNode(arg, vars, depth + 1));
      const a0 = evaluatedArgs[0];
      const a1 = evaluatedArgs[1];
      switch (node.name) {
        case 'sin':
          if (a0 === undefined) throw new MathEvalError('Missing arg for sin');
          result = Math.sin(a0);
          break;
        case 'cos':
          if (a0 === undefined) throw new MathEvalError('Missing arg for cos');
          result = Math.cos(a0);
          break;
        case 'tan':
          if (a0 === undefined) throw new MathEvalError('Missing arg for tan');
          result = Math.tan(a0);
          break;
        case 'sqrt':
          if (a0 === undefined) throw new MathEvalError('Missing arg for sqrt');
          result = Math.sqrt(a0);
          break;
        case 'abs':
          if (a0 === undefined) throw new MathEvalError('Missing arg for abs');
          result = Math.abs(a0);
          break;
        case 'log':
          if (a0 === undefined) throw new MathEvalError('Missing arg for log');
          result = Math.log(a0);
          break;
        case 'exp':
          if (a0 === undefined) throw new MathEvalError('Missing arg for exp');
          result = Math.exp(a0);
          break;
        case 'pow':
          if (a0 === undefined || a1 === undefined) throw new MathEvalError('Missing args for pow');
          result = Math.pow(a0, a1);
          break;
        case 'min':
          result = Math.min(...evaluatedArgs);
          break;
        case 'max':
          result = Math.max(...evaluatedArgs);
          break;
        default:
          throw new MathEvalError(`Unknown function "${node.name}"`);
      }
      break;
    }
  }

  if (!Number.isFinite(result)) {
    throw new MathEvalError('Result is not a finite number');
  }
  return result;
}

export function evaluateMathAst(ast: MathAstNode, vars: Record<string, number> = {}): number {
  return evalNode(ast, vars, 0);
}

export function safeEvaluateMathAst(
  ast: MathAstNode,
  vars: Record<string, number> = {},
): number | null {
  try {
    return evalNode(ast, vars, 0);
  } catch {
    return null;
  }
}
