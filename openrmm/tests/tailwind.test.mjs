import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/postcss';
import postcss from 'postcss';

// The stylesheet as scripts/build.mjs compiles it (Tailwind 4 through
// @tailwindcss/postcss), unminified, compiled once for every test below.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stylesPath = path.join(root, 'src/styles.css');
const styles = await readFile(stylesPath, 'utf8');
const css = (await postcss([tailwindcss({ base: root, optimize: { minify: false } })])
  .process(styles, { from: stylesPath })).css;
const sources = await Promise.all((await readdir(path.join(root, 'src')))
  .filter((name) => name.endsWith('.jsx'))
  .map((name) => readFile(path.join(root, 'src', name), 'utf8')));
const html = await readFile(path.join(root, 'index.html'), 'utf8');
const classTokens = new Set([...sources, html].flatMap((source) =>
  [...source.matchAll(/["'`]([^"'`\n]*)["'`]/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)));
const escape = (name) => name.replace(/[/:.[\]#]/g, (c) => '\\' + c);
const generated = (name) => css.includes('.' + escape(name) + ' ') || css.includes('.' + escape(name) + '{')
  || css.includes('.' + escape(name) + ':') || css.includes('.' + escape(name) + ',');

test('the console builds with Tailwind 4 and keeps its theme in the stylesheet', () => {
  assert.match(styles, /^@import "tailwindcss" source\(none\);$/m);
  assert.doesNotMatch(styles, /@tailwind (base|components|utilities)/);
  assert.match(css, /--color-panel: var\(--panel\)/);
  assert.match(css, /--radius-xl: 10px/);
  assert.ok(generated('rounded-xl') && generated('bg-panel') && generated('animate-fade-in'));
});

// The status colours are chosen at runtime (`text-${tone}`), so only the
// inline source makes Tailwind generate them.
test('the runtime status colours are generated', () => {
  for (const name of ['text-ok', 'text-warn', 'text-run', 'text-bad', 'text-muted', 'fill-ok', 'fill-warn', 'fill-bad']) {
    assert.ok(generated(name), `${name} is missing from the stylesheet`);
  }
});

// Tailwind 3 never rendered an opacity on the var() palette; those classes
// stay off so the upgrade changes nothing visible. Border colours are the
// exception, covered by the next test.
test('the palette opacity classes Tailwind 3 never rendered stay off', () => {
  for (const name of ['bg-elevated/40', 'hover:bg-elevated/40', 'bg-panel/70', 'focus:ring-brand/25', 'bg-warn/[0.04]', 'text-faint/70']) {
    assert.ok(classTokens.has(name), `${name} is no longer used; drop it from the dormant list`);
    assert.ok(!generated(name), `${name} is generated, which changes how the console looks`);
  }
});

// Those border colours fall back to the gray-200 default: a neutral line on
// the light theme, which keeps it, and a near-white one on the dark theme,
// round tinted cards, status pills and badges. Each one the console uses needs
// a dark-theme rule ("Tinted borders" in src/styles.css) drawing that theme's
// line colour, as the light theme draws a neutral one, and no rule that
// reaches the light theme.
test('palette border colours with an opacity draw the line colour on the dark theme only', () => {
  const borders = [...classTokens].filter((name) => /^(?:[a-z-]+:)*border-(?:line2?|ok|warn|run|bad|brand|brandhi)\/\d+$/.test(name));
  assert.ok(borders.length > 10, 'expected the console to use opacity border colours');
  const rules = [];
  postcss.parse(css).walkRules((rule) => { rules.push(rule); });
  for (const name of borders) {
    assert.match(name, /^border-[a-z0-9]+\/\d+$/, `${name} carries a variant; give it a dark-theme rule of its own and extend this test`);
    const cls = '.' + escape(name);
    const matching = rules.filter((rule) => rule.selectors.some((s) => s.endsWith(cls)));
    assert.ok(matching.length > 0, `${name} has no dark-theme rule, so it draws a near-white line there`);
    for (const rule of matching) {
      for (const selector of rule.selectors.filter((s) => s.endsWith(cls))) {
        assert.equal(selector, ':where(html:not(.light)) ' + cls, `${name} is styled outside the dark theme by "${selector}"`);
      }
      assert.equal(rule.nodes.find((node) => node.prop === 'border-color')?.value, 'var(--color-line)', `${name} does not draw the line colour`);
    }
  }
});

// On the dark theme a soft fill (bg-oksoft, ...) shows an element's edge by
// itself, so the line is dropped there and kept where it is the only edge.
// The rule has to list every tinted border class in use: a pill or card that
// took up a new one would otherwise get a border back on the dark theme.
test('on the dark theme a soft fill takes the place of the tinted border', () => {
  const borders = [...classTokens].filter((name) => /^border-(?:ok|warn|run|bad|brand|brandhi)\/\d+$/.test(name));
  const prefix = ':where(html:not(.light)) :where(.bg-oksoft, .bg-warnsoft, .bg-badsoft, .bg-runsoft, .bg-brandsoft):is(';
  let rule;
  postcss.parse(css).walkRules((r) => { if (r.selector.startsWith(prefix)) rule = r; });
  assert.ok(rule, 'no dark-theme rule drops the tinted border on a soft fill');
  assert.match(rule.nodes.find((node) => node.prop === 'border-color')?.value ?? '', /^(?:transparent|#0000)$/);
  assert.deepEqual(rule.selector.slice(prefix.length, -1).split(/,\s*/).sort(), borders.map((name) => '.' + escape(name)).sort(),
    'the rule must list exactly the tinted border classes the console uses');
  // Same specificity as the line rule, so it has to come after it.
  const lastLine = Math.max(...borders.map((name) => css.lastIndexOf(':where(html:not(.light)) .' + escape(name))));
  assert.ok(lastLine > 0 && css.indexOf(prefix) > lastLine, 'the soft-fill rule must follow the line rule it overrides');
});

// CodeBlock, CodeEditor and OutputBlock are dark in both themes. A line inside
// one that follows the theme (border-line, a tinted border) is near-white on
// it in the light theme; only the outer edge, against the page, may follow it.
test('lines inside the always-dark code surfaces keep dark colours', async () => {
  const ui = await readFile(path.join(root, 'src/ui.jsx'), 'utf8');
  for (const name of ['CodeBlock', 'CodeEditor', 'OutputBlock']) {
    const start = ui.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} is not in src/ui.jsx`);
    const body = ui.slice(start, ui.indexOf('\n}\n', start));
    const themed = [...body.matchAll(/["'`\s](border-(?:line2?|ok|warn|run|bad|brand|brandhi)(?:\/\d+)?)(?=["'`\s])/g)].map((m) => m[1]);
    assert.deepEqual(themed, ['border-line2'], `${name} draws a theme-coloured line inside its dark surface`);
    assert.match(body, /CODE_SURFACE_LINE/, `${name} should draw its inner line with CODE_SURFACE_LINE`);
  }
  assert.match(ui, /const CODE_SURFACE_LINE = 'border-\[#24262f\]';/);
  assert.ok(generated('border-[#24262f]'), 'the code surface line colour is not generated');
});

// The browser draws native controls (checkboxes, date pickers, a select's
// list) from color-scheme, not from the palette: each theme has to declare its
// own, or the dark theme shows light ones, such as white checkboxes.
test('each theme declares its color-scheme for the native controls', () => {
  assert.match(css, /:root \{\s*color-scheme: dark;\s*\}/, 'the dark theme (the default) declares no color-scheme');
  assert.match(css, /html\.light \{\s*color-scheme: light;\s*\}/, 'the light theme declares no color-scheme');
});

// Tailwind 4 spaces children with :where(> :not(:last-child)) and no
// specificity; the console keeps Tailwind 3's rule for every stack it uses.
test('every space-y and divide class in use keeps Tailwind 3 semantics', () => {
  const stacks = [...classTokens].filter((name) => /^(?:[a-z]+:)?(?:space-[xy]|divide)(?:-|$)/.test(name));
  assert.ok(stacks.length > 5, 'expected the console to use stacks');
  for (const name of stacks) {
    const v3 = '.' + escape(name) + ' > :not([hidden]) ~ :not([hidden])';
    assert.ok(css.includes(v3), `${name} has no Tailwind 3 rule in src/styles.css ("Tailwind 3 stacks")`);
    assert.ok(!css.includes(':where(.' + escape(name) + ' > :not(:last-child))'), `${name} is also generated with Tailwind 4's selector`);
  }
});

test('Tailwind 3 defaults the console relied on are kept', () => {
  assert.match(css, /border-color: #e5e7eb/, 'bare borders keep the gray-200 default');
  assert.match(css, /var\(--tw-ring-color, ?#3b82f680\)/, 'rings without a colour keep blue-500 at 50%');
  assert.match(css, /input::placeholder, textarea::placeholder \{\s*color: #9ca3af;/);
  assert.match(css, /td, th, option \{\s*padding: revert-layer;/, 'table cells keep the browser padding');
  // The skeleton sweep sits at -translate-x-full; its keyframes must animate the
  // same property or the sweep stops halfway.
  assert.match(css, /@keyframes shimmer \{\s*100% \{\s*translate: 100%;/);
});

// The console's own rules must not beat every utility: in Tailwind 3 an input
// with a utility font kept it over `textarea, input { font-family: inherit }`.
test('the console rules sit in the utilities layer, after the utilities', () => {
  const layered = styles.slice(styles.lastIndexOf('@layer utilities {'));
  assert.match(layered, /textarea, input \{ font-family: inherit; \}/);
  assert.match(layered, /:root \{/);
});

// Tailwind 4 kept some Tailwind 3 names with another meaning (shadow-sm is now
// the old bare shadow, rounded-sm the old bare rounded...), and the upgrade
// renamed every use. A class copied from a Tailwind 3 snippet would silently
// render differently, so the names that changed meaning or vanished stay out.
test('no Tailwind 3 utility name whose meaning changed comes back', () => {
  const renamed = { rounded: 'rounded-sm', shadow: 'shadow-sm', 'outline-none': 'outline-hidden', 'backdrop-blur': 'backdrop-blur-sm' };
  const found = [];
  for (const source of [...sources, html]) {
    for (const m of source.matchAll(/["'`]([^"'`\n]*)["'`]/g)) {
      const tokens = m[1].split(/\s+/).filter(Boolean);
      if (tokens.length < 2) continue; // a class list, not a word such as an event name
      for (const token of tokens) {
        const name = token.split(':').at(-1).replace(/^!/, '');
        if (Object.hasOwn(renamed, name)) found.push(`${token} (use ${renamed[name]})`);
      }
    }
  }
  assert.deepEqual(found, []);
});

// The build and the image compile the stylesheet the way these tests do.
test('the build and the image use the Tailwind 4 pipeline', async () => {
  const build = await readFile(path.join(root, 'scripts/build.mjs'), 'utf8');
  const dockerfile = await readFile(path.join(root, '..', 'Dockerfile'), 'utf8');
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.match(build, /from '@tailwindcss\/postcss'/);
  assert.match(build, /tailwindcss\(\{[^}]*optimize: true/, 'Lightning CSS has to flatten nesting and prefix for the browser floor');
  assert.doesNotMatch(build, /from 'autoprefixer'|tailwind\.config\.cjs/, 'no Tailwind 3 config or autoprefixer in the build');
  assert.doesNotMatch(dockerfile, /tailwind\.config/);
  assert.match(pkg.devDependencies.tailwindcss, /^4\.\d+\.\d+$/, 'tailwindcss is pinned to an exact 4.x');
  assert.equal(pkg.devDependencies['@tailwindcss/postcss'], pkg.devDependencies.tailwindcss, 'the PostCSS plugin matches the engine');
  assert.equal(pkg.devDependencies.autoprefixer, undefined);
  assert.equal(pkg.dependencies.tailwindcss, undefined, 'Tailwind is build-time only');
});
