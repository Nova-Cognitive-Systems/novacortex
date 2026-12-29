/**
 * WordPiece encoder for pairs of texts, for the uncased BERT vocabulary of
 * the English cross-encoder.
 *
 * It follows the tokenizer file of the model: the BERT normalizer (control
 * characters removed, whitespace unified, CJK characters set apart, accents
 * stripped, lowercase), the BERT pre-tokenizer (split at whitespace and at
 * every punctuation character) and greedy longest-match WordPiece. A pair is
 * `[CLS] query [SEP] candidate [SEP]` with segment 0 up to the first `[SEP]`
 * and segment 1 after it.
 *
 * The names of the special tokens are plain text when they occur in a query
 * or a candidate. A stored text cannot add a separator to the model input.
 * The reference tokenizer maps such a name to the special token; there the
 * ids differ from it on purpose.
 *
 * The character classes are those of the Unicode version of the runtime.
 * The reference uses an older table: a combining mark, a punctuation or a
 * format character that Unicode assigned in recent years can end in other
 * tokens there, mostly as the unknown token on both sides.
 */
import { fitPair, type PairEncoding } from '../embedding-local.js';

interface WordPieceFile {
  model?: {
    type?: string;
    vocab?: Record<string, number>;
    unk_token?: string;
    continuing_subword_prefix?: string;
    max_input_chars_per_word?: number;
  };
  normalizer?: {
    type?: string;
    clean_text?: boolean;
    handle_chinese_chars?: boolean;
    strip_accents?: boolean | null;
    lowercase?: boolean;
  };
}

const WHITESPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
/**
 * Control, format and private-use characters. The reference removes them
 * before it unifies whitespace, so a vertical tab, a form feed and U+0085
 * leave the text; tab, line feed and carriage return stay whitespace. An
 * unassigned code point stays in the text and ends as the unknown token.
 */
const CONTROL = /[\p{Cc}\p{Cf}\p{Co}]/u;
const KEPT_CONTROL = /[\t\n\r]/;
const NONSPACING_MARK = /\p{Mn}/u;
const PUNCTUATION = /[!-/:-@[-`{-~\p{P}]/u;

function isCjk(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x20000 && code <= 0x2a6df) ||
    (code >= 0x2a700 && code <= 0x2b73f) ||
    (code >= 0x2b740 && code <= 0x2b81f) ||
    (code >= 0x2b920 && code <= 0x2ceaf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x2f800 && code <= 0x2fa1f)
  );
}

export class WordPieceEncoder {
  private readonly vocab: Map<string, number>;
  private readonly unk: number;
  private readonly cls: number;
  private readonly sep: number;
  private readonly prefix: string;
  private readonly maxWordChars: number;
  private readonly cleanText: boolean;
  private readonly cjk: boolean;
  private readonly stripAccents: boolean;
  private readonly lowercase: boolean;

  /** Builds the encoder from the content of a `tokenizer.json`. */
  constructor(tokenizerJson: string) {
    const parsed = JSON.parse(tokenizerJson) as WordPieceFile;
    const model = parsed.model;
    if (model?.type !== 'WordPiece' || !model.vocab) throw new Error('tokenizer file holds no WordPiece vocabulary');
    this.vocab = new Map(Object.entries(model.vocab));
    this.unk = this.idOf(model.unk_token ?? '[UNK]');
    this.cls = this.idOf('[CLS]');
    this.sep = this.idOf('[SEP]');
    this.prefix = model.continuing_subword_prefix ?? '##';
    this.maxWordChars = model.max_input_chars_per_word ?? 100;
    const normalizer = parsed.normalizer ?? {};
    this.cleanText = normalizer.clean_text !== false;
    this.cjk = normalizer.handle_chinese_chars !== false;
    this.lowercase = normalizer.lowercase !== false;
    this.stripAccents = normalizer.strip_accents ?? this.lowercase;
  }

  /** Token ids of one text, without special tokens. */
  tokens(text: string): number[] {
    const ids: number[] = [];
    for (const word of this.split(this.normalize(text))) this.pieces(word, ids);
    return ids;
  }

  pair(query: readonly number[], text: readonly number[], maxTokens: number): PairEncoding {
    const fit = fitPair(query.length, text.length, maxTokens, 3);
    const first = [this.cls, ...query.slice(0, fit.query), this.sep];
    const second = [...text.slice(0, fit.text), this.sep];
    return {
      ids: [...first, ...second],
      typeIds: [...first.map(() => 0), ...second.map(() => 1)],
    };
  }

  private idOf(token: string): number {
    const id = this.vocab.get(token);
    if (id === undefined) throw new Error(`tokenizer vocabulary has no ${token}`);
    return id;
  }

  private normalize(text: string): string {
    let out = '';
    for (const ch of text) {
      if (this.cleanText) {
        if (ch === '\ufffd' || (CONTROL.test(ch) && !KEPT_CONTROL.test(ch))) continue;
        if (WHITESPACE.test(ch)) {
          out += ' ';
          continue;
        }
      }
      out += this.cjk && isCjk(ch.codePointAt(0) ?? 0) ? ` ${ch} ` : ch;
    }
    if (this.stripAccents) {
      let stripped = '';
      for (const ch of out.normalize('NFD')) if (!NONSPACING_MARK.test(ch)) stripped += ch;
      out = stripped;
    }
    if (this.lowercase) {
      // Per character, as the reference does: a final sigma has no form of its own.
      let lowered = '';
      for (const ch of out) lowered += ch.toLowerCase();
      out = lowered;
    }
    return out;
  }

  /** Words between whitespace; every punctuation character is a word of its own. */
  private split(text: string): string[] {
    const words: string[] = [];
    let current = '';
    for (const ch of text) {
      if (WHITESPACE.test(ch)) {
        if (current) words.push(current);
        current = '';
      } else if (PUNCTUATION.test(ch)) {
        if (current) words.push(current);
        words.push(ch);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current) words.push(current);
    return words;
  }

  /** Longest match first; a word with a piece outside the vocabulary is one unknown token. */
  private pieces(word: string, out: number[]): void {
    const chars = Array.from(word);
    if (chars.length > this.maxWordChars) {
      out.push(this.unk);
      return;
    }
    const found: number[] = [];
    let start = 0;
    while (start < chars.length) {
      let end = chars.length;
      let match: number | undefined;
      while (end > start) {
        const piece = (start > 0 ? this.prefix : '') + chars.slice(start, end).join('');
        match = this.vocab.get(piece);
        if (match !== undefined) break;
        end -= 1;
      }
      if (match === undefined) {
        out.push(this.unk);
        return;
      }
      found.push(match);
      start = end;
    }
    for (const id of found) out.push(id);
  }
}
