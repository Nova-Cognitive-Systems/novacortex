/**
 * K.26: the reply grammar of the answer service. This file is the contract of
 * the grammar for the whole answer wave; K.25 and K.27 keep it green and
 * unchanged.
 *
 *   NOTES:
 *   - [<label>] "<quote>"
 *   - [<label>, <label>] "<quote>" => <value>
 *   COMPUTE: <text>
 *   ANSWER: <text>
 *
 * The test calls the parser and the note check of
 * packages/core/src/services/answer/notes.ts and the label lookup of
 * packages/core/src/services/answer/context.ts directly. The context is built
 * here from 40 entries of a history and, through the second list of the
 * function that builds a context, two entries with the labels P1 and P2.
 *
 * Every text in this file is written for the test. Nothing is sent anywhere.
 */
import { beforeAll, describe, expect, it } from 'vitest';

const NAMESPACE = 'grammar_contract';
const HISTORY = 40;

interface Entry {
  label: string;
  content: string;
  date?: string;
  memoryId?: string;
}

interface Context {
  text: string;
  entries: Entry[];
  characters: number;
  entriesLeftOut: number;
}

interface RawNote {
  labels: string[];
  quote: string;
  value?: string;
}

interface Parsed {
  notes: RawNote[];
  dropped: number;
  computation?: string;
  answer: string;
}

interface Note {
  label: string;
  memoryId?: string;
  date?: string;
  quote: string;
  furtherLabels?: string[];
  value?: string;
}

interface Checked {
  notes: Note[];
  dropped: number;
}

interface GrammarApi {
  buildAnswerContext: (
    results: unknown[],
    options: { namespace: string; maxChars?: number },
    extra?: { prefix: string; entries: Array<{ content: string; date?: Date }> },
  ) => Context;
  entryByLabel: (context: Context, label: string) => Entry | undefined;
  parseReply: (reply: string) => Parsed;
  checkNotes: (parsed: Parsed, context: Context) => Checked;
}

/** The content of history entry `n`. Entry 10 holds quotation marks. */
function contentOf(n: number): string {
  if (n === 10) return 'History entry 10: she said "keep the brass lantern" and left room 10.';
  return `History entry ${n}: the lantern hangs in room ${n}.`;
}

function dayOf(n: number): string {
  return new Date(Date.UTC(2031, 0, n)).toISOString().slice(0, 10);
}

function historyResult(n: number) {
  const timestamp = new Date(Date.UTC(2031, 0, n, 9, 30));
  return {
    memory: {
      id: { id: `mem-${n}`, namespace: NAMESPACE },
      content: contentOf(n),
      createdAt: new Date(Date.UTC(2032, 5, 1)),
      metadata: { tags: [], source: { type: 'conversation', sessionId: 'grammar-session', timestamp } },
    },
  };
}

const PROFILE = [
  { content: 'Profile: the user keeps bees on the roof.', date: new Date(Date.UTC(2031, 2, 5, 12, 0)) },
  { content: 'Profile: the user is allergic to walnuts.', date: new Date(Date.UTC(2031, 2, 6, 12, 0)) },
];

let api: GrammarApi;
let context: Context;

function read(reply: string): { parsed: Parsed; checked: Checked; dropped: number } {
  const parsed = api.parseReply(reply);
  const checked = api.checkNotes(parsed, context);
  return { parsed, checked, dropped: parsed.dropped + checked.dropped };
}

function manyNotes(count: number): string {
  return Array.from({ length: count }, (_, index) => `- [${index + 1}] "lantern hangs in room ${index + 1}."`)
    .filter((line) => !line.startsWith('- [10]'))
    .join('\n');
}

beforeAll(async () => {
  const core = (await import('@novacortex/core')) as unknown as Partial<GrammarApi>;
  for (const name of ['buildAnswerContext', 'entryByLabel', 'parseReply', 'checkNotes'] as const) {
    expect(typeof core[name], `missing functionality: the core does not export ${name}`).toBe('function');
  }
  api = core as GrammarApi;
  context = api.buildAnswerContext(
    Array.from({ length: HISTORY }, (_, index) => historyResult(index + 1)),
    { namespace: NAMESPACE, maxChars: 200000 },
    { prefix: 'P', entries: PROFILE },
  );
});

describe('the context of the contract', () => {
  it('has the entries 1 to 40 of the history and the entries P1 and P2 of the second list', () => {
    const labels = context.entries.map((entry) => entry.label);
    expect(labels.filter((label) => /^\d+$/.test(label))).toEqual(Array.from({ length: HISTORY }, (_, index) => String(index + 1)));
    expect(labels.filter((label) => !/^\d+$/.test(label)).sort()).toEqual(['P1', 'P2']);
    expect(context.entries).toHaveLength(HISTORY + 2);
    expect(context.entriesLeftOut).toBe(0);
    for (const label of ['[1]', '[40]', '[P1]', '[P2]']) expect(context.text, label).toContain(label);
  });

  it('returns an entry for its label, and nothing for a label that no entry has', () => {
    expect(api.entryByLabel(context, '17')!.content).toBe(contentOf(17));
    expect(api.entryByLabel(context, '17')!.memoryId).toBe('mem-17');
    expect(api.entryByLabel(context, '17')!.date).toBe(dayOf(17));
    expect(api.entryByLabel(context, 'P1')!.content).toBe(PROFILE[0]!.content);
    expect(api.entryByLabel(context, 'P2')!.content).toBe(PROFILE[1]!.content);
    for (const label of ['41', '0', 'P3', 'p1', 'Q1', '']) {
      expect(api.entryByLabel(context, label), label).toBeUndefined();
    }
  });
});

describe('note lines', () => {
  it('reads one label and a quote; two labels; a value after =>; two labels and a value', () => {
    const { parsed, checked, dropped } = read(
      [
        'NOTES:',
        '- [3] "the lantern hangs in room 3"',
        '- [4, 9] "lantern hangs in room 4"',
        '- [5] "lantern hangs in room 5" => room 5',
        '- [6, 7] "lantern hangs in room 6" => 2 rooms',
        'ANSWER: Four rooms.',
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    expect(parsed.answer).toBe('Four rooms.');
    expect(parsed.notes.map((note) => note.labels)).toEqual([['3'], ['4', '9'], ['5'], ['6', '7']]);
    expect(checked.notes).toHaveLength(4);

    const [one, two, three, four] = checked.notes as [Note, Note, Note, Note];
    expect(one.label).toBe('3');
    expect(one.quote).toBe('the lantern hangs in room 3');
    expect(one.furtherLabels ?? []).toEqual([]);
    expect(one.value).toBeUndefined();
    expect(one.date).toBe(dayOf(3));
    expect(one.memoryId).toBe('mem-3');

    expect(two.label).toBe('4');
    expect(two.quote).toBe('lantern hangs in room 4');
    expect(two.furtherLabels).toEqual(['9']);
    expect(two.value).toBeUndefined();
    expect(two.date).toBe(dayOf(4));

    expect(three.label).toBe('5');
    expect(three.quote).toBe('lantern hangs in room 5');
    expect(three.furtherLabels ?? []).toEqual([]);
    expect(three.value).toBe('room 5');
    expect(three.date).toBe(dayOf(5));

    expect(four.label).toBe('6');
    expect(four.quote).toBe('lantern hangs in room 6');
    expect(four.furtherLabels).toEqual(['7']);
    expect(four.value).toBe('2 rooms');
    expect(four.date).toBe(dayOf(6));
    expect(four.memoryId).toBe('mem-6');
  });

  it('accepts P1 as the first label and P2 as a further label, and no label that the context does not print', () => {
    const { checked, dropped } = read(
      [
        'NOTES:',
        '- [P1] "the user keeps bees on the roof"',
        '- [2, P2] "lantern hangs in room 2"',
        '- [P3] "the user keeps bees on the roof"',
        '- [41] "lantern hangs in room 4"',
        '- [p1] "the user keeps bees on the roof"',
        'ANSWER: Bees.',
      ].join('\n'),
    );
    expect(checked.notes.map((note) => note.label)).toEqual(['P1', '2']);
    expect(checked.notes[0]!.date).toBe('2031-03-05');
    expect(checked.notes[0]!.quote).toBe('the user keeps bees on the roof');
    expect(checked.notes[1]!.furtherLabels).toEqual(['P2']);
    expect(checked.notes[1]!.date).toBe(dayOf(2));
    expect(dropped).toBe(3);
  });

  it('drops a note with an unknown further label', () => {
    const { checked, dropped } = read(['NOTES:', '- [8, 99] "lantern hangs in room 8"', '- [8] "lantern hangs in room 8"', 'ANSWER: Room 8.'].join('\n'));
    expect(checked.notes).toHaveLength(1);
    expect(checked.notes[0]!.furtherLabels ?? []).toEqual([]);
    expect(dropped).toBe(1);
  });

  it('drops and counts a line without a quotation mark', () => {
    const { parsed, checked, dropped } = read(
      ['NOTES:', '- [8] lantern hangs in room 8', '- [9] "lantern hangs in room 9"', 'ANSWER: Room 9.'].join('\n'),
    );
    expect(parsed.notes).toHaveLength(1);
    expect(parsed.dropped).toBe(1);
    expect(checked.notes.map((note) => note.label)).toEqual(['9']);
    expect(dropped).toBe(1);
    expect(parsed.answer).toBe('Room 9.');
  });

  it('reads a quote that holds a quotation mark to the last mark before " => ", and to the last mark of a line without a value', () => {
    const { checked, dropped } = read(
      [
        'NOTES:',
        '- [10] "she said "keep the brass lantern" and left" => a brass lantern',
        '- [10] "said "keep the brass lantern" and"',
        'ANSWER: A brass lantern.',
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    expect(checked.notes).toHaveLength(2);
    expect(checked.notes[0]!.quote).toBe('she said "keep the brass lantern" and left');
    expect(checked.notes[0]!.value).toBe('a brass lantern');
    expect(checked.notes[1]!.quote).toBe('said "keep the brass lantern" and');
    expect(checked.notes[1]!.value).toBeUndefined();
  });

  it('cuts a value of 300 characters to 200', () => {
    const { checked, dropped } = read(['NOTES:', `- [11] "lantern hangs in room 11" => ${'v'.repeat(300)}`, 'ANSWER: Room 11.'].join('\n'));
    expect(dropped).toBe(0);
    expect(checked.notes[0]!.value).toBe('v'.repeat(200));
    expect(checked.notes[0]!.quote).toBe('lantern hangs in room 11');
  });

  it('reads typographic quotation marks', () => {
    const { checked, dropped } = read(
      [
        'NOTES:',
        '- [12] \u201clantern hangs in room 12\u201d',
        '- [13] \u201clantern hangs in room 13\u201d => thirteen',
        '- [14] \u201elantern hangs in room 14\u201c',
        '- [15] \u00ablantern hangs in room 15\u00bb => fifteen',
        'ANSWER: Four rooms.',
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    expect(checked.notes.map((note) => note.quote)).toEqual([
      'lantern hangs in room 12',
      'lantern hangs in room 13',
      'lantern hangs in room 14',
      'lantern hangs in room 15',
    ]);
    expect(checked.notes.map((note) => note.value)).toEqual([undefined, 'thirteen', undefined, 'fifteen']);
  });
});

describe('the COMPUTE line', () => {
  it('is returned as the computation', () => {
    const { parsed, dropped } = read(
      ['NOTES:', '- [2] "lantern hangs in room 2" => 2', '- [3] "lantern hangs in room 3" => 3', 'COMPUTE: 2 + 3 = 5', 'ANSWER: Five.'].join('\n'),
    );
    expect(parsed.computation).toBe('2 + 3 = 5');
    expect(parsed.answer).toBe('Five.');
    expect(dropped).toBe(0);
  });

  it('is absent from a reply without the line', () => {
    const { parsed } = read(['NOTES:', '- [2] "lantern hangs in room 2"', 'ANSWER: Room 2.'].join('\n'));
    expect(parsed.computation).toBeUndefined();
  });

  it('is read once: a second line is ignored', () => {
    const { parsed, checked, dropped } = read(
      ['NOTES:', '- [2] "lantern hangs in room 2" => 2', 'COMPUTE: 2 + 2 = 4', 'COMPUTE: 9 + 9 = 18', 'ANSWER: Four.'].join('\n'),
    );
    expect(parsed.computation).toBe('2 + 2 = 4');
    expect(parsed.answer).toBe('Four.');
    expect(checked.notes).toHaveLength(1);
    expect(dropped).toBe(0);
  });
});

describe('the number of notes that are kept', () => {
  it('is 12 for a reply with 35 valid notes and no COMPUTE line', () => {
    const { parsed, checked } = read(['NOTES:', manyNotes(36), 'ANSWER: Many rooms.'].join('\n'));
    expect(parsed.notes).toHaveLength(35);
    expect(parsed.dropped).toBe(0);
    expect(checked.notes).toHaveLength(12);
    expect(checked.notes.map((note) => note.label)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '11', '12', '13']);
  });

  it('is 30 for the same notes with a COMPUTE line', () => {
    const { parsed, checked } = read(['NOTES:', manyNotes(36), 'COMPUTE: 35 rooms', 'ANSWER: 35 rooms.'].join('\n'));
    expect(parsed.notes).toHaveLength(35);
    expect(parsed.dropped).toBe(0);
    expect(parsed.computation).toBe('35 rooms');
    expect(checked.notes).toHaveLength(30);
    expect(checked.notes[0]!.label).toBe('1');
    expect(checked.notes[29]!.label).toBe('31');
  });
});

describe('one reply that uses every part', () => {
  it('is parsed without a dropped line', () => {
    const { parsed, checked, dropped } = read(
      [
        'NOTES:',
        '- [P1] "the user keeps bees on the roof" => bees',
        '- [16, 17] "lantern hangs in room 16" => room 16',
        '- [18, P2] "lantern hangs in room 18"',
        '- [19] "lantern hangs in room 19" => room 19',
        'COMPUTE: 16 + 18 + 19 = 53',
        'ANSWER: Three rooms.',
        'The numbers of the rooms add up to 53.',
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    expect(parsed.dropped).toBe(0);
    expect(checked.dropped).toBe(0);
    expect(checked.notes.map((note) => note.label)).toEqual(['P1', '16', '18', '19']);
    expect(checked.notes.map((note) => note.furtherLabels ?? [])).toEqual([[], ['17'], ['P2'], []]);
    expect(checked.notes.map((note) => note.value)).toEqual(['bees', 'room 16', undefined, 'room 19']);
    expect(checked.notes.map((note) => note.date)).toEqual(['2031-03-05', dayOf(16), dayOf(18), dayOf(19)]);
    expect(parsed.computation).toBe('16 + 18 + 19 = 53');
    expect(parsed.answer).toBe('Three rooms.\nThe numbers of the rooms add up to 53.');
  });
});

describe('replies without notes, and without an answer line', () => {
  it('reads "NOTES: none"', () => {
    const { parsed, checked, dropped } = read('NOTES: none\nANSWER: I do not have that information in my memory.');
    expect(parsed.notes).toEqual([]);
    expect(checked.notes).toEqual([]);
    expect(dropped).toBe(0);
    expect(parsed.answer).toBe('I do not have that information in my memory.');
  });

  it('reads a reply without NOTES:', () => {
    const { parsed, checked, dropped } = read('ANSWER: Room 3.');
    expect(parsed.notes).toEqual([]);
    expect(checked.notes).toEqual([]);
    expect(dropped).toBe(0);
    expect(parsed.answer).toBe('Room 3.');
  });

  it('takes a reply without ANSWER: as the answer, with no notes', () => {
    const plain = read('The lantern hangs in room 3.');
    expect(plain.parsed.answer).toBe('The lantern hangs in room 3.');
    expect(plain.parsed.notes).toEqual([]);
    expect(plain.checked.notes).toEqual([]);

    const reply = ['NOTES:', '- [3] "lantern hangs in room 3"', 'It is room 3.'].join('\n');
    const noted = read(reply);
    expect(noted.parsed.answer).toBe(reply);
    expect(noted.parsed.notes).toEqual([]);
    expect(noted.checked.notes).toEqual([]);
    expect(noted.parsed.computation).toBeUndefined();
  });
});
