import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = join(__dirname, '..');
const files = (readdirSync(src, { recursive: true }) as string[]).filter(f => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.startsWith('generated'));

/** The text between the tags of a piece of a template. */
const textOf = (html: string) => html.replace(/<(?:"[^"]*"|[^">])*>/g, '').trim();
/** A field hidden from screen readers, such as a tree row's checkbox whose row says its state, needs no name. */
const isNamed = (tag: string) => /aria-label|\[id\]=|\sid=|aria-hidden="true"/.test(tag);

describe('the templates', () => {
  it('name every checkbox, radio button and switch: by its label\'s text or by aria-label', () => {
    const nameless = files.flatMap(f =>
      [...readFileSync(join(src, f), 'utf8').matchAll(/<label\b(?:"[^"]*"|[^">])*class="c8y-(?:checkbox|radio|switch)[^]*?<\/label>/g)]
        .map(m => m[0])
        .filter(label => !textOf(label) && !/<input\b(?:"[^"]*"|[^">])*aria-label/.test(label))
        .map(label => `${f}: ${label.replace(/\s+/g, ' ').slice(0, 120)}`)
    );
    expect(nameless).toEqual([]);
  });

  it('name every other field that shows', () => {
    const nameless = files.flatMap(f => {
      const text = readFileSync(join(src, f), 'utf8').replace(/<label\b[^]*?<\/label>/g, '');
      return [...text.matchAll(/<(?:input|select|textarea)\s(?:"[^"]*"|[^">])*>/g)].map(m => m[0]).filter(tag => !isNamed(tag) && !/class="hidden"/.test(tag)).map(tag => `${f}: ${tag.replace(/\s+/g, ' ').slice(0, 160)}`);
    });
    expect(nameless).toEqual([]);
  });
});
