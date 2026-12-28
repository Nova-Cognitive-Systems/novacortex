/**
 * Design tokens of the web UI (K.17).
 *
 * The file reads the sources of packages/web only: no browser, no build and no
 * network. It pins the approved palette, computes the WCAG contrast from the
 * token values, and guards every source file against colour literals. Later
 * parts of the ticket add tests here and shorten LATER_PARTS.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const webRoot = path.join(repoRoot, 'packages', 'web');
const srcRoot = path.join(webRoot, 'src');

const TOKEN_FILE = 'app/tokens.css';
const GLOBALS_FILE = 'app/globals.css';
const FONTS_FILE = 'app/fonts.css';
const LAYOUT_FILE = 'app/layout.tsx';
const THEME_FILE = 'lib/theme.ts';
const PROVIDER_FILE = 'components/theme-provider.tsx';
const STORAGE_KEY = 'novacortex-theme-design';
const APP_LAYOUT_FILE = 'app/(app)/layout.tsx';
const HEADER_FILE = 'components/app-header.tsx';
const SIDEBAR_FILE = 'components/sidebar.tsx';
const SWITCHER_FILE = 'components/theme-switcher.tsx';
const WORDMARK_FILE = 'components/wordmark.tsx';
const LOGIN_FILE = 'app/login/page.tsx';
const API_FILE = 'lib/api.ts';
const BROWSER_STORAGE_FILE = 'lib/browser-storage.ts';

/** The two marketing pages keep their inline styles for good (C-31). */
const MARKETING_PAGES = ['app/pricing/page.tsx', 'app/benchmark/page.tsx'];

/** Unused landing components. Part d removes the directory. */
const LANDING_DIR = 'components/landing/';

/** Files with colour literals that a later part converts. Part d empties the list. */
const LATER_PARTS: string[] = [];

const SETTINGS_FILE = 'app/(app)/settings/page.tsx';

const MODES = ['dark', 'light'] as const;
type Mode = (typeof MODES)[number];

/** A missing file reads as empty, so a test fails on its assertion and not on the read. */
function readSource(file: string): string {
  const full = path.join(srcRoot, file);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}

function sourceFiles(dir = srcRoot): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.(?:css|ts|tsx)$/.test(entry.name)) return [];
    return [path.relative(srcRoot, full).split(path.sep).join('/')];
  }).sort();
}

type Rule = { selector: string; body: string };

/** Innermost rules of a stylesheet. An at-rule that wraps other rules is not a rule of its own. */
function cssRules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim().replace(/\s+/g, ' '),
    body: match[2],
  }));
}

function selectorsOf(rule: Rule): string[] {
  return rule.selector.split(',').map((part) => part.trim());
}

function declarations(body: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of body.split(';')) {
    const at = part.indexOf(':');
    if (at > 0) found.set(part.slice(0, at).trim(), part.slice(at + 1).trim().replace(/\s+/g, ' '));
  }
  return found;
}

function tokensFor(mode: Mode): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of cssRules(readSource(TOKEN_FILE))) {
    if (!selectorsOf(rule).includes(`.${mode}`)) continue;
    for (const [name, value] of declarations(rule.body)) merged.set(name, value);
  }
  return merged;
}

const APPROVED: Record<Mode, Record<string, string>> = {
  dark: {
    '--nc-bg': '#0a0e17',
    '--nc-surface-1': '#111827',
    '--nc-accent': '#00f0ff',
    '--nc-danger': '#ff5fae',
    '--nc-label': '#d0e8f0',
  },
  light: {
    '--nc-accent': '#00707f',
    '--nc-danger': '#c2185b',
    '--nc-label': '#0a0e17',
  },
};

const MEMORY_TYPES = ['episodic', 'semantic', 'procedural', 'working'];

const REQUIRED = [
  '--nc-bg',
  '--nc-surface-1',
  '--nc-surface-2',
  '--nc-label',
  '--nc-label-2',
  '--nc-accent',
  '--nc-on-accent',
  '--nc-accent-tint',
  '--nc-danger',
  '--nc-on-danger',
  '--nc-danger-tint',
  '--nc-hairline',
  '--nc-control-border',
  '--nc-focus-ring',
  '--nc-scrim',
  ...MEMORY_TYPES.flatMap((type) => [`--nc-memory-${type}`, `--nc-memory-${type}-tint`]),
];

type Rgb = [number, number, number];
type Rgba = { rgb: Rgb; alpha: number };

const HEX = /^#[0-9a-f]{6}$/i;
const TRANSLUCENT = /^color-mix\(in srgb, var\((--nc-[\w-]+)\) (\d+(?:\.\d+)?)%, transparent\)$/;

/** NaN channels for a missing or malformed token, so that every comparison with it fails. */
function resolveColour(tokens: Map<string, string>, name: string): Rgba {
  const value = tokens.get(name) ?? '';
  if (HEX.test(value)) {
    const channel = (at: number): number => Number.parseInt(value.slice(at, at + 2), 16);
    return { rgb: [channel(1), channel(3), channel(5)], alpha: 1 };
  }
  const mix = TRANSLUCENT.exec(value);
  if (mix && mix[1] !== name) {
    const base = resolveColour(tokens, mix[1]);
    return { rgb: base.rgb, alpha: base.alpha * (Number(mix[2]) / 100) };
  }
  return { rgb: [Number.NaN, Number.NaN, Number.NaN], alpha: 1 };
}

function over(top: Rgba, bottom: Rgb): Rgb {
  const blend = (at: number): number => top.rgb[at] * top.alpha + bottom[at] * (1 - top.alpha);
  return [blend(0), blend(1), blend(2)];
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Contrast of one token on a stack of tokens, bottom first. A translucent layer is blended. */
function contrastOn(mode: Mode, name: string, ...stack: string[]): number {
  const tokens = tokensFor(mode);
  let ground: Rgb = [0, 0, 0];
  for (const layer of stack) ground = over(resolveColour(tokens, layer), ground);
  return contrast(over(resolveColour(tokens, name), ground), ground);
}

const PALETTE = 'slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const COLOUR_UTILITY = '(?:bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|divide|from|via|to|fill|stroke|shadow|inset-shadow|inset-ring|drop-shadow|text-shadow|accent|caret|decoration|placeholder)';
const COLOUR_WORDS = 'white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|cyan|magenta|silver|gold|navy|teal|lime|maroon|olive|aqua|fuchsia';

const LITERALS: [string, RegExp][] = [
  ['hex value', /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi],
  ['colour function', /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.+-]/gi],
  ['palette class', new RegExp(`(?<![\\w-])${COLOUR_UTILITY}-(?:${PALETTE})-\\d{2,3}(?!\\w)`, 'g')],
  ['palette variable', new RegExp(`--color-(?:(?:${PALETTE})-\\d{2,3}|white|black)(?!\\w)`, 'g')],
  ['white or black class', new RegExp(`(?<![\\w-])${COLOUR_UTILITY}-(?:white|black)(?![\\w-])`, 'g')],
  ['colour keyword in a style', new RegExp(`\\b(?:\\w*[cC]olor|background|fill|stroke|border\\w*|outline|boxShadow|fillStyle|strokeStyle)\\s*[:=]\\s*\\{?\\s*["'\`](?:[^"'\`]*[\\s,(])?(?:${COLOUR_WORDS})(?![\\w-])`, 'g')],
];
const CSS_KEYWORD = new RegExp(`:[^;{}]*[\\s,(:](?:${COLOUR_WORDS})(?![\\w-])[^;{}]*(?=[;}])`, 'g');

function colourLiterals(file: string, text = readSource(file)): string[] {
  const found = LITERALS.flatMap(([kind, pattern]) => [...text.matchAll(pattern)].map((match) => `${kind}: ${match[0]}`));
  if (file.endsWith('.css')) {
    const plain = text.replace(/\/\*[\s\S]*?\*\//g, '');
    found.push(...[...plain.matchAll(CSS_KEYWORD)].map((match) => `colour keyword${match[0]}`));
  }
  return found;
}

describe('design tokens', () => {
  it.each(MODES)('defines every token for the %s mode', (mode) => {
    expect(existsSync(path.join(srcRoot, TOKEN_FILE))).toBe(true);
    const tokens = tokensFor(mode);
    expect(REQUIRED.filter((name) => !tokens.has(name))).toEqual([]);
  });

  it.each(MODES)('keeps the approved values of the %s mode', (mode) => {
    const tokens = tokensFor(mode);
    const actual = Object.fromEntries(Object.keys(APPROVED[mode]).map((name) => [name, tokens.get(name)?.toLowerCase()]));
    expect(actual).toEqual(APPROVED[mode]);
  });

  it.each(MODES)('holds complete colours in the %s mode: hex or a translucent mix of a token', (mode) => {
    const colours = [...tokensFor(mode)].filter(([name]) => name.startsWith('--nc-'));
    expect(colours.length).toBeGreaterThanOrEqual(REQUIRED.length);
    expect(colours.filter(([, value]) => !HEX.test(value) && !TRANSLUCENT.test(value))).toEqual([]);
  });

  it('applies the dark values without a class and lets the light class win over them', () => {
    const selectors = cssRules(readSource(TOKEN_FILE)).map(selectorsOf);
    const dark = selectors.findIndex((list) => list.includes(':root') && list.includes('.dark'));
    const light = selectors.findIndex((list) => list.includes('.light'));
    expect(dark).toBeGreaterThanOrEqual(0);
    expect(light).toBeGreaterThan(dark);
  });

  it('keeps the body dark behind the marketing pages, also with the light class', () => {
    const selectors = cssRules(readSource(TOKEN_FILE)).map(selectorsOf);
    const dark = selectors.find((list) => list.includes('.dark')) ?? [];
    // The whole list, because one more specific entry makes :root win over .light in the built CSS.
    expect(dark).toEqual([':root', '.dark', 'body:where(:has([data-theme="dark"]))']);
    for (const page of MARKETING_PAGES) {
      expect(readSource(page.replace('page.tsx', 'layout.tsx')), page).toMatch(/<div data-theme="dark">\{children\}<\/div>/);
    }
  });

  it('gives every colour of the Tailwind theme its value from a token', () => {
    const theme = cssRules(readSource(GLOBALS_FILE)).filter((rule) => rule.selector.startsWith('@theme'));
    const colours = theme.flatMap((rule) => [...declarations(rule.body)]).filter(([name]) => name.startsWith('--color-'));
    const names = colours.map(([name]) => name.slice('--color-'.length));
    expect(names).toEqual(expect.arrayContaining([
      'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground',
      'primary', 'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground',
      'accent', 'accent-foreground', 'destructive', 'destructive-foreground', 'border', 'input', 'ring',
    ]));
    const defined = tokensFor('dark');
    const unbound = colours.filter(([, value]) => {
      const token = /^var\((--nc-[\w-]+)\)$/.exec(value);
      return !token || !defined.has(token[1]);
    });
    expect(unbound).toEqual([]);
  });
});

describe.each(MODES)('contrast in the %s mode', (mode) => {
  const grounds = ['--nc-bg', '--nc-surface-1'];

  it.each(grounds)('keeps text readable on %s', (ground) => {
    for (const text of ['--nc-label', '--nc-label-2', '--nc-accent', '--nc-danger']) {
      expect(contrastOn(mode, text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps labels readable on the raised fill', () => {
    expect(contrastOn(mode, '--nc-label', '--nc-surface-2')).toBeGreaterThanOrEqual(4.5);
    expect(contrastOn(mode, '--nc-label-2', '--nc-surface-2')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps text readable on a filled accent and danger surface', () => {
    expect(contrastOn(mode, '--nc-on-accent', '--nc-accent')).toBeGreaterThanOrEqual(4.5);
    expect(contrastOn(mode, '--nc-on-danger', '--nc-danger')).toBeGreaterThanOrEqual(4.5);
  });

  it.each(grounds)('keeps the control border and the focus ring visible on %s', (ground) => {
    expect(contrastOn(mode, '--nc-control-border', ground)).toBeGreaterThanOrEqual(3);
    expect(contrastOn(mode, '--nc-focus-ring', ground)).toBeGreaterThanOrEqual(3);
  });

  it.each(grounds)('keeps the text of a tinted badge readable on %s', (ground) => {
    for (const name of ['--nc-accent', '--nc-danger', ...MEMORY_TYPES.map((type) => `--nc-memory-${type}`)]) {
      expect(contrastOn(mode, name, ground, `${name}-tint`), `${name} on its tint on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('colour guard', () => {
  it('recognises each kind of literal and lets semantic names through', () => {
    const literals = [
      'color: #fff;', 'bg-[#ff5600]', 'rgba(0,240,255,0.08)', 'hsl(21 100% 50% / 0.4)', 'text-red-500',
      'dark:bg-slate-700', 'border-t-green-500/50', 'text-white', 'bg-black/80', 'var(--color-red-500)', 'style={{ color: "white" }}',
    ];
    expect(literals.filter((text) => colourLiterals('sample.tsx', text).length === 0)).toEqual([]);
    expect(colourLiterals('sample.css', 'a { color: black; }')).toHaveLength(1);
    const allowed = [
      'text-primary-foreground', 'bg-transparent', 'whitespace-nowrap', 'border-b', 'href="#main"', 'backgroundColor="transparent"',
      'var(--nc-accent)', 'color-mix(in srgb, var(--nc-bg) 60%, transparent)', 'text-destructive/80', 'fill="currentColor"',
    ];
    expect(allowed.filter((text) => colourLiterals('sample.tsx', text).length > 0)).toEqual([]);
    expect(colourLiterals('sample.css', 'a { white-space: nowrap; color: inherit; }')).toEqual([]);
  });

  it('finds no colour literal outside the token file, the marketing pages and the files of later parts', () => {
    const exempt = new Set([TOKEN_FILE, ...MARKETING_PAGES, ...LATER_PARTS]);
    const files = sourceFiles().filter((file) => !exempt.has(file));
    expect(files).toContain(GLOBALS_FILE);
    const offenders = files.map((file) => ({ file, literals: colourLiterals(file) })).filter((entry) => entry.literals.length > 0);
    expect(offenders).toEqual([]);
  });

  it('lists only files that still hold a literal, and no primitive', () => {
    expect(LATER_PARTS.filter((file) => colourLiterals(file).length === 0)).toEqual([]);
    expect(LATER_PARTS.filter((file) => file === GLOBALS_FILE || file.startsWith('components/ui/'))).toEqual([]);
  });

  it('wraps no token in hsl()', () => {
    expect(sourceFiles().filter((file) => readSource(file).includes('hsl(var('))).toEqual([]);
  });

  it('holds no CRT rule in globals.css', () => {
    const css = readSource(GLOBALS_FILE);
    expect(css).not.toBe('');
    expect(['nc-scanline', 'nc-flicker', 'nc-horzGlitch'].filter((name) => css.includes(name))).toEqual([]);
  });
});

type ThemeModule = { THEME_STORAGE_KEY: string; themeInitScript: string };

describe('theme', () => {
  it('binds the dark variant to the class on the html element', () => {
    expect(readSource(GLOBALS_FILE)).toMatch(/@custom-variant dark \(&:(?:where|is)\(\.dark, \.dark \*\)\);/);
  });

  it('sets the class in an inline script in the head of the root layout', () => {
    const head = /<head>([\s\S]*?)<\/head>/.exec(readSource(LAYOUT_FILE))?.[1] ?? '';
    expect(head).toMatch(/<script\s+dangerouslySetInnerHTML=\{\{\s*__html:\s*themeInitScript\s*\}\}/);
    expect(readSource(LAYOUT_FILE)).toMatch(/import \{[^}]*\bthemeInitScript\b[^}]*\} from "@\/lib\/theme"/);
  });

  it('shares the existing storage key between the script and the theme provider', async () => {
    expect(readSource(THEME_FILE)).toContain(`THEME_STORAGE_KEY = "${STORAGE_KEY}"`);
    const theme = await import(pathToFileURL(path.join(srcRoot, THEME_FILE)).href) as ThemeModule;
    expect(theme.themeInitScript).toContain(JSON.stringify(STORAGE_KEY));
    const provider = readSource(PROVIDER_FILE);
    expect(provider).toMatch(/import \{[^}]*\bTHEME_STORAGE_KEY\b[^}]*\} from "@\/lib\/theme"/);
    expect(provider).not.toMatch(/["'`]novacortex-theme/);
  });

  it('follows the stored choice, and the operating system without one', async () => {
    expect(existsSync(path.join(srcRoot, THEME_FILE))).toBe(true);
    const { themeInitScript } = await import(pathToFileURL(path.join(srcRoot, THEME_FILE)).href) as ThemeModule;
    const run = (stored: string | null | Error, systemDark: boolean): string[] => {
      const classes = new Set<string>();
      const localStorage = {
        getItem: (key: string): string | null => {
          if (stored instanceof Error) throw stored;
          return key === STORAGE_KEY ? stored : null;
        },
      };
      const matchMedia = (query: string): { matches: boolean } => ({ matches: query.includes('dark') === systemDark });
      const classList = { add: (name: string) => classes.add(name), remove: (...names: string[]) => names.forEach((name) => classes.delete(name)) };
      new Function('localStorage', 'matchMedia', 'document', themeInitScript)(localStorage, matchMedia, { documentElement: { classList } });
      return [...classes];
    };
    expect(run(null, true)).toEqual(['dark']);
    expect(run(null, false)).toEqual(['light']);
    expect(run('light', true)).toEqual(['light']);
    expect(run('dark', false)).toEqual(['dark']);
    expect(run('unknown', false)).toEqual(['light']);
    expect(run(new Error('storage is blocked'), false)).toEqual(['light']);
  });
});

describe('mark', () => {
  it('serves the icon of the repository as the only icon', () => {
    const copy = path.join(webRoot, 'public', 'icon.svg');
    expect(existsSync(copy)).toBe(true);
    expect(readFileSync(copy).equals(readFileSync(path.join(repoRoot, 'icon.svg')))).toBe(true);
    expect(readSource(LAYOUT_FILE)).toMatch(/icons:\s*\{\s*icon:\s*"\/icon\.svg"\s*,?\s*\}/);
    expect(existsSync(path.join(srcRoot, 'app', 'favicon.ico'))).toBe(false);
  });
});

describe('touch targets', () => {
  it('extends the switch to at least 44 by 44 px', () => {
    const classes = /\bpeer relative [\w\s.:-]+/.exec(readSource('components/ui/switch.tsx'))?.[0].split(' ') ?? [];
    const steps = (pattern: RegExp): number => Number(classes.map((name) => pattern.exec(name)?.[1]).find(Boolean) ?? Number.NaN) * 4;
    expect(classes).toContain('border');
    // The inset counts from the padding box, so the 1px border on each side is not part of the target.
    const reach = 2 * steps(/^after:-inset-([\d.]+)$/) - 2;
    expect(steps(/^h-([\d.]+)$/) + reach).toBeGreaterThanOrEqual(44);
    expect(steps(/^w-([\d.]+)$/) + reach).toBeGreaterThanOrEqual(44);
  });
});

describe('typography', () => {
  it('sets the body in the system font stack', () => {
    const rules = cssRules(readSource(GLOBALS_FILE));
    const variables = new Map(rules.flatMap((rule) => [...declarations(rule.body)]).filter(([name]) => name.startsWith('--')));
    const body = rules.filter((rule) => selectorsOf(rule).includes('body')).flatMap((rule) => [...declarations(rule.body)]);
    let stack = new Map(body).get('font-family') ?? '';
    for (let depth = 0; depth < 3; depth += 1) {
      stack = stack.replace(/var\((--[\w-]+)\)/g, (whole, name: string) => variables.get(name) ?? whole);
    }
    const families = stack.split(',').map((family) => family.trim().replace(/["']/g, ''));
    expect(families).toEqual(['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif']);
  });

  it('sets no heading in uppercase', () => {
    const rules = cssRules(readSource(GLOBALS_FILE)).filter((rule) => /(?:^|[\s,>+~(])h[1-6]\b/.test(rule.selector));
    expect(rules.filter((rule) => /text-transform:\s*uppercase/.test(rule.body)).map((rule) => rule.selector)).toEqual([]);
    const files = sourceFiles().filter((file) => file.endsWith('.tsx') && !MARKETING_PAGES.includes(file) && !file.startsWith(LANDING_DIR));
    expect(files.filter((file) => /<h[1-6]\b[^>]*\buppercase\b/.test(readSource(file)))).toEqual([]);
  });

  it('uses no font weight below 400 in the product UI', () => {
    const files = sourceFiles().filter((file) => !MARKETING_PAGES.includes(file));
    const light = files.filter((file) => {
      const text = readSource(file).replace(/@font-face\s*\{[^}]*\}/g, '');
      return /font-weight:\s*(?:[1-3]?\d{1,2}(?!\d)|lighter)/.test(text)
        || /\bfontWeight\s*[:=]\s*\{?\s*["']?(?:[1-3]?\d{1,2}(?!\d)|lighter)/.test(text)
        || /(?<![\w-])font-(?:thin|extralight|light|\[[1-3]?\d{1,2}\])(?![\w-])/.test(text);
    });
    expect(light).toEqual([]);
  });

  it('keeps the Outfit 300 face for the marketing pages', () => {
    const faces = readSource(FONTS_FILE).match(/@font-face\s*\{[^}]*\}/g) ?? [];
    expect(faces.filter((face) => /font-family:\s*'Outfit'/.test(face) && /font-weight:\s*300;/.test(face))).toHaveLength(1);
  });
});

describe('app shell', () => {
  /** Tags of a component in source order, without the type arguments of a call. */
  const tags = (file: string): string[] => [...readSource(file).matchAll(/(?<![\w])<([A-Za-z]\w*)/g)].map((match) => match[1]);
  const shell = (): string => [APP_LAYOUT_FILE, HEADER_FILE, SIDEBAR_FILE].map(readSource).join('\n');
  const count = (pattern: RegExp): number => [...shell().matchAll(pattern)].length;

  it('starts with a skip link that leads to the main region', () => {
    const layout = readSource(APP_LAYOUT_FILE);
    expect(tags(APP_LAYOUT_FILE).find((tag) => tag !== 'div')).toBe('a');
    const target = /<a\s+href="#([\w-]+)"/.exec(layout)?.[1];
    expect(target).toBeTruthy();
    const main = /<main\b[^>]*>/.exec(layout)?.[0] ?? '';
    expect(main).toContain(`id="${target}"`);
    expect(main).toContain('tabIndex={-1}');
  });

  it('has one main, one labelled nav and one header', () => {
    expect(count(/<main\b/g)).toBe(1);
    expect(count(/<header\b/g)).toBe(1);
    expect(count(/<nav\b/g)).toBe(1);
    expect(count(/<nav\b[^>]*\baria-label="[^"]+"/g)).toBe(1);
    expect(count(/<h1\b/g)).toBe(0);
  });

  it('has a glass header: a translucent token with a blur of 24px, above the scrolling page', () => {
    const header = /<header\b[^>]*>/.exec(readSource(HEADER_FILE))?.[0] ?? '';
    expect(header).toMatch(/\bsticky\b/);
    expect(header).toMatch(/\bbg-glass\b/);
    // backdrop-blur-xl is 24px in the theme of Tailwind 4.
    expect(header).toMatch(/\bbackdrop-blur-xl\b/);
    expect(readSource(GLOBALS_FILE)).toContain('--color-glass: var(--nc-glass);');
    for (const mode of MODES) expect(resolveColour(tokensFor(mode), '--nc-glass').alpha, mode).toBeLessThan(1);
  });

  it('keeps a focused control clear of the sticky header', () => {
    const header = /<header\b[^>]*>/.exec(readSource(HEADER_FILE))?.[0] ?? '';
    const height = Number(/\bh-(\d+)\b/.exec(header)?.[1]) * 0.25;
    const padding = Number(/html\s*\{[^}]*scroll-padding-top:\s*([\d.]+)rem;/.exec(readSource(GLOBALS_FILE))?.[1]);
    // The focus ring reaches 4px beyond the control.
    expect(padding).toBeGreaterThanOrEqual(height + 0.25);
  });

  it('shows the focus on the main region after the skip link', () => {
    const main = /<main\b[^>]*>/.exec(readSource(APP_LAYOUT_FILE))?.[0] ?? '';
    expect(main).not.toMatch(/\boutline-none\b/);
    expect(main).toMatch(/\s-outline-offset-2\b/);
  });

  it.each(MODES)('keeps labels readable on the glass while a filled control scrolls below it in the %s mode', (mode) => {
    for (const below of ['--nc-bg', '--nc-surface-1', '--nc-accent', '--nc-danger']) {
      for (const text of ['--nc-label', '--nc-label-2']) {
        expect(contrastOn(mode, text, below, '--nc-glass'), `${text} over ${below}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('marks the current page in the navigation', () => {
    expect(readSource(SIDEBAR_FILE)).toMatch(/aria-current=\{[^}]*"page"/);
  });

  it('opens the navigation of a small screen as a dialog that traps the focus', () => {
    const sidebar = readSource(SIDEBAR_FILE);
    expect(sidebar).toMatch(/<DialogPrimitive\.Content\b/);
    expect(sidebar).toMatch(/<DialogTitle\b/);
    expect(sidebar).toMatch(/<DialogOverlay\b/);
  });

  it('offers system, dark and light in the theme switcher, as one group of radio buttons', () => {
    const switcher = readSource(SWITCHER_FILE);
    const values = [...switcher.matchAll(/\bvalue: "(\w+)"/g)].map((match) => match[1]).sort();
    expect(values).toEqual(['dark', 'light', 'system']);
    expect(switcher).toMatch(/<fieldset\b/);
    expect(switcher).toMatch(/<legend\b/);
    expect(switcher).toMatch(/type="radio"/);
    expect(switcher).toMatch(/checked=\{choice === /);
    expect(shell()).toMatch(/<ThemeSwitcher\b/);
  });

  it('gives the links and the theme choices a target of 44px on a small screen', () => {
    expect(readSource(SIDEBAR_FILE)).toMatch(/\bmax-lg:min-h-11\b/);
    expect(readSource(SWITCHER_FILE)).toMatch(/\bmax-lg:min-h-11\b/);
  });
});

describe('wordmark', () => {
  it('shows the mark and the name in Chakra Petch, on the shell and on the login page', () => {
    const wordmark = readSource(WORDMARK_FILE);
    expect(wordmark).toContain('src="/icon.svg"');
    expect(wordmark).toContain('NovaCortex');
    expect(wordmark).toMatch(/\bfont-wordmark\b/);
    expect(readSource(GLOBALS_FILE)).toMatch(/--font-wordmark:\s*'Chakra Petch'/);
    for (const file of [HEADER_FILE, LOGIN_FILE]) expect(readSource(file), file).toMatch(/<Wordmark\b/);
  });

  it('uses Chakra Petch for the wordmark only', () => {
    const allowed = new Set([FONTS_FILE, TOKEN_FILE, GLOBALS_FILE, THEME_FILE, WORDMARK_FILE, ...MARKETING_PAGES]);
    const files = sourceFiles().filter((file) => !allowed.has(file) && !file.startsWith(LANDING_DIR));
    expect(files.filter((file) => /Chakra|font-wordmark/.test(readSource(file)))).toEqual([]);
    const uses = cssRules(readSource(GLOBALS_FILE)).filter((rule) => !rule.selector.startsWith('@theme') && /Chakra|font-wordmark/.test(rule.body));
    expect(uses.map((rule) => rule.selector)).toEqual([]);
    expect(readSource(WORDMARK_FILE)).not.toBe('');
  });
});

type BrowserStorage = {
  readStorage: (key: string) => string | null;
  writeStorage: (key: string, value: string) => boolean;
  removeStorage: (key: string) => void;
  storageWorks: () => boolean;
};

describe('blocked storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  async function withStorage(get: () => unknown, use: (storage: BrowserStorage) => void): Promise<void> {
    expect(existsSync(path.join(srcRoot, BROWSER_STORAGE_FILE))).toBe(true);
    const storage = await import(pathToFileURL(path.join(srcRoot, BROWSER_STORAGE_FILE)).href) as BrowserStorage;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get });
    try {
      use(storage);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }

  it('reads nothing and reports a failed write when the browser refuses the storage', async () => {
    await withStorage(() => { throw new Error('access denied'); }, (storage) => {
      expect(storage.readStorage('key')).toBeNull();
      expect(storage.writeStorage('key', 'value')).toBe(false);
      expect(() => storage.removeStorage('key')).not.toThrow();
      expect(storage.storageWorks()).toBe(false);
    });
  });

  it('stores as before when the browser allows it, and leaves no trace of the check', async () => {
    const entries = new Map<string, string>();
    const working = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    };
    await withStorage(() => working, (storage) => {
      expect(storage.storageWorks()).toBe(true);
      expect(entries.size).toBe(0);
      expect(storage.writeStorage('key', 'value')).toBe(true);
      expect(storage.readStorage('key')).toBe('value');
      storage.removeStorage('key');
      expect(storage.readStorage('key')).toBeNull();
    });
  });

  it('leaves no unguarded access in the login page and in the helpers it calls', () => {
    for (const file of [LOGIN_FILE, API_FILE]) {
      expect(readSource(file), file).toContain('@/lib/browser-storage');
      expect(readSource(file).match(/\blocalStorage\s*[.[]/g) ?? [], file).toEqual([]);
    }
  });

  it('checks the storage before it spends a bootstrap code, which works only once', () => {
    const login = readSource(LOGIN_FILE);
    const check = login.indexOf('storageWorks()');
    expect(check).toBeGreaterThan(0);
    expect(login.indexOf('/setup/exchange')).toBeGreaterThan(check);
  });
});

describe('shared blocks', () => {
  it.each([
    ['PageHeader', 'components/page-header.tsx'],
    ['EmptyState', 'components/empty-state.tsx'],
    ['InlineAlert', 'components/inline-alert.tsx'],
    ['StatTile', 'components/stat-tile.tsx'],
    ['ListRow', 'components/list-row.tsx'],
  ])('exports %s once, from %s', (name, file) => {
    const declaration = new RegExp(`export function ${name}\\b`);
    expect(readSource(file)).toMatch(declaration);
    expect(sourceFiles().filter((source) => declaration.test(readSource(source)))).toEqual([file]);
  });

  it('cuts off a long label of a stat tile', () => {
    const label = /<span\b[^>]*>\{label\}/.exec(readSource('components/stat-tile.tsx'))?.[0] ?? '';
    expect(label).toMatch(/\bmin-w-0\b/);
    expect(label).toMatch(/\btruncate\b/);
  });

  it('shows a spinner while the connection is made, and stops it for reduced motion', () => {
    const connecting = /if \(isLoading\) \{([\s\S]*?)\n  \}/.exec(readSource('components/empty-state.tsx'))?.[1] ?? '';
    expect(connecting).toMatch(/\banimate-spin\b/);
    expect(connecting).toMatch(/\bmotion-reduce:animate-none\b/);
  });
});

describe('app pages', () => {
  const pages = (): string[] => sourceFiles().filter((file) => file.startsWith('app/(app)/') && file.endsWith('page.tsx'));

  it('renders the title of every app page through PageHeader', () => {
    expect(pages()).toEqual(expect.arrayContaining([
      'app/(app)/agents/page.tsx',
      'app/(app)/dashboard/page.tsx',
      'app/(app)/graph/page.tsx',
      'app/(app)/knowledge/page.tsx',
      'app/(app)/memories/page.tsx',
      'app/(app)/memories/[namespace]/[id]/page.tsx',
      'app/(app)/namespaces/page.tsx',
      'app/(app)/processor/page.tsx',
      'app/(app)/settings/page.tsx',
    ]));
    for (const file of pages()) {
      const source = readSource(file);
      expect(source, file).toMatch(/import \{[^}]*\bPageHeader\b[^}]*\} from "@\/components\/page-header"/);
      expect(source, file).toMatch(/<PageHeader\b/);
      expect(source.match(/<h1\b/g) ?? [], file).toEqual([]);
    }
  });

  it('leaves the colour guard list with the landing directory only', () => {
    expect(LATER_PARTS).toEqual([]);
    expect(LATER_PARTS.every((file) => file.startsWith(LANDING_DIR))).toBe(true);
  });
});

describe('settings storage', () => {
  it('leaves no unguarded localStorage access on the settings page', () => {
    expect(readSource(SETTINGS_FILE)).toContain('@/lib/browser-storage');
    expect(readSource(SETTINGS_FILE).match(/\blocalStorage\s*[.[]/g) ?? []).toEqual([]);
  });
});

describe('review fixes', () => {
  it('lets a knowledge bucket be chosen from a 44 px control over the name and the description, with a focus ring that truncate does not clip', () => {
    const page = readSource('app/(app)/knowledge/page.tsx');
    const row = readSource('components/list-row.tsx');
    const list = /buckets\.map\(\(bucket\) => \(([\s\S]*?)\)\)/.exec(page)?.[1] ?? '';
    expect(list.length).toBeGreaterThan(0);
    expect(list).not.toMatch(/w-full truncate text-left/);

    const pageButton = /<button\b[\s\S]*?<\/button>/.exec(list)?.[0] ?? '';
    const pageButtonCoversBoth = /bucket\.name/.test(pageButton) && /bucket\.description/.test(pageButton);
    const rowButton = /<button\b[\s\S]*?<\/button>/.exec(row)?.[0] ?? '';
    const rowButtonCoversBoth = /\{title\}/.test(rowButton) && /\{description\}/.test(rowButton) && /\bonClick\b/.test(list);
    expect(pageButtonCoversBoth || rowButtonCoversBoth).toBe(true);

    const control = pageButtonCoversBoth ? pageButton : rowButton;
    expect(control).toMatch(/\bmin-h-11\b|\bmin-h-\[44px\]/);
    expect(control).toMatch(/focus-visible:(?:outline-2|ring-2)/);
    expect(control).toMatch(/outline-offset-\[-2px\]|ring-inset/);
    expect(row).not.toMatch(/className="truncate[^"]*"[\s\S]{0,240}<button\b/);
  });

  it('shows the search empty state when a filter matches nothing, and the loading state while the first memories request is pending', () => {
    const list = readSource('components/memory-list.tsx');
    const page = readSource('app/(app)/memories/page.tsx');
    expect(list).toContain('EmptySearchResults');
    expect(list).toContain('EmptyMemories');
    expect(list).toMatch(/filtered|searchQuery/);
    expect(page).toMatch(/isPlaceholderData/);
    expect(page).toMatch(/<MemoryList[\s\S]{0,400}(?:filtered|searchQuery|filtersActive)/);
  });
});

/** Opening tags of `name`, including nested braces in attribute values. */
function openingTags(source: string, name: string): string[] {
  const found: string[] = [];
  const start = new RegExp(`<${name}\\b`, 'g');
  let match: RegExpExecArray | null;
  while ((match = start.exec(source))) {
    let index = match.index + match[0].length;
    let depth = 0;
    while (index < source.length) {
      const char = source[index];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (char === '>' && depth === 0) {
        found.push(source.slice(match.index, index + 1));
        break;
      }
      index += 1;
    }
  }
  return found;
}

describe('feedback and accessibility', () => {
  it('calls neither alert() nor confirm() in the product UI', () => {
    const offenders = sourceFiles().flatMap((file) => {
      const hits = [...readSource(file).matchAll(/(?<![\w.])(?:window\.)?(?:alert|confirm)\s*\(/g)];
      return hits.map((hit) => `${file}: ${hit[0]}`);
    });
    expect(offenders).toEqual([]);
  });

  it('exports ConfirmDialog with role alertdialog, a title and a description', () => {
    const file = 'components/ui/confirm-dialog.tsx';
    const source = readSource(file);
    expect(source, file).toMatch(/export function ConfirmDialog\b/);
    expect(source, file).toMatch(/role=["']alertdialog["']/);
    expect(source, file).toMatch(/<(?:DialogTitle|AlertDialogTitle)\b/);
    expect(source, file).toMatch(/<(?:DialogDescription|AlertDialogDescription)\b/);
    expect(source, file).toMatch(/onOpenAutoFocus|cancelRef|Cancel/);
  });

  it('puts the toast in an aria-live region that the keyboard can dismiss', () => {
    const file = 'components/ui/toast.tsx';
    const source = readSource(file);
    expect(source, file).toMatch(/export function (?:Toast|ToastProvider|Toaster)\b/);
    expect(source, file).toMatch(/aria-live=\{?["']?(?:polite|assertive)/);
    expect(source, file).toMatch(/aria-live/);
    expect(source, file).toMatch(/Dismiss|dismiss/);
    expect(readSource('components/providers.tsx')).toMatch(/Toast/);
  });

  it('gives every button with size="icon" an aria-label', () => {
    const missing = sourceFiles().flatMap((file) => {
      if (!file.endsWith('.tsx') || MARKETING_PAGES.includes(file)) return [];
      return openingTags(readSource(file), 'Button')
        .filter((tag) => /\bsize=["']icon["']/.test(tag) && !/\baria-label=/.test(tag))
        .map((tag) => `${file}: ${tag.replace(/\s+/g, ' ').slice(0, 80)}`);
    });
    expect(missing).toEqual([]);
  });

  it('gives an aria-label to a button whose text is hidden at a narrow viewport', () => {
    const missing = sourceFiles().flatMap((file) => {
      if (!file.endsWith('.tsx') || MARKETING_PAGES.includes(file)) return [];
      const source = readSource(file);
      return [...source.matchAll(/<Button\b[\s\S]*?<\/Button>/g)]
        .map((match) => match[0])
        .filter((block) => /<span\b[^>]*\bhidden\b/.test(block) && !/\baria-label=/.test(openingTags(block, 'Button')[0] ?? ''))
        .map((block) => `${file}: ${block.replace(/\s+/g, ' ').slice(0, 100)}`);
    });
    expect(missing).toEqual([]);
    const detail = readSource('app/(app)/memories/[namespace]/[id]/page.tsx');
    for (const label of ['Edit', 'Delete', 'Cancel', 'Save']) {
      expect(detail, label).toMatch(new RegExp(`aria-label="${label}"`));
    }
  });

  it('names the memory content field in edit mode', () => {
    const detail = readSource('app/(app)/memories/[namespace]/[id]/page.tsx');
    const textarea = /<Textarea\b[\s\S]*?\/>/.exec(detail)?.[0] ?? '';
    expect(textarea.length).toBeGreaterThan(0);
    expect(textarea).toMatch(/aria-label="Content"/);
  });

  it('returns focus to the trigger after Escape closes the delete memory and create token dialogs', () => {
    const detail = readSource('app/(app)/memories/[namespace]/[id]/page.tsx');
    const tokens = readSource('components/access-tokens-panel.tsx');
    expect(detail).toMatch(/onCloseAutoFocus/);
    expect(detail).toMatch(/\.focus\(\)/);
    expect(tokens).toMatch(/onCloseAutoFocus/);
    expect(tokens).toMatch(/\.focus\(\)/);
  });

  it('removes the unused landing directory and empties the colour guard', () => {
    expect(existsSync(path.join(srcRoot, 'components', 'landing'))).toBe(false);
    expect(LATER_PARTS).toEqual([]);
    expect(sourceFiles().filter((file) => file.startsWith(LANDING_DIR))).toEqual([]);
  });

  it('keeps #4a7a8a on the marketing pages only', () => {
    const offenders = sourceFiles().filter((file) => !MARKETING_PAGES.includes(file) && readSource(file).includes('#4a7a8a'));
    expect(offenders).toEqual([]);
    const pricing = readSource('app/pricing/page.tsx').split('\n');
    expect(pricing[123]).toContain('#4a7a8a');
    expect(pricing[160]).toContain('#4a7a8a');
  });

  it('shows a visible keyboard focus ring on a memory card', () => {
    const card = readSource('components/memory-card.tsx');
    const link = openingTags(card, 'Link')[0] ?? '';
    expect(link.length).toBeGreaterThan(0);
    expect(link).toMatch(/focus-visible:(?:outline-2|ring-2|outline)/);
    expect(card).toMatch(/focus-visible:/);
  });

  it('reports blocked storage when Save and Reload cannot write the API URL', () => {
    const settings = readSource(SETTINGS_FILE);
    const save = /const handleSaveApiUrl = useCallback\(\(\) => \{([\s\S]*?)\n  \}, \[customApiUrl\]\);/.exec(settings)?.[1] ?? '';
    expect(save.length).toBeGreaterThan(0);
    expect(save).toMatch(/writeStorage\(/);
    expect(save).toMatch(/if\s*\(\s*!?\s*writeStorage|writeStorage\([^)]+\)\s*===?\s*false|!\s*saved/);
    expect(settings).toMatch(/InlineAlert|useToast|toast\(/);
    expect(save).not.toMatch(/writeStorage\([^)]+\);\s*setApiUrlSaved\(true\);\s*setTimeout[\s\S]*window\.location\.reload/);
  });
});
