/**
 * Secrets in connector files: passwords, tokens and SNMP communities that a file may hold as
 * plain text (`password = "..."`). The UI hides their values on screen (masked form fields, a
 * blurred TOML view, masked previews); the file itself is unchanged. `*_file` keys name a file
 * on the gateway, not a secret, and are shown.
 *
 * Plain TypeScript, without Angular, so it is unit-tested as it is.
 */

const SECRET_NAMES = 'password|passphrase|token|secret|community';
const SECRET_KEY = new RegExp(`^(?:[a-z0-9_-]+_)?(?:${SECRET_NAMES})$`, 'i');

/** Whether a TOML key holds a secret, such as `password` or `auth_password` (not `password_file`). */
export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key) && !/^allow_/i.test(key);
}

/** Where a secret's value is: 1-based line and columns, `end` exclusive, quotes not included. */
export interface SecretRange {
  line: number;
  start: number;
  end: number;
}

// A bare or quoted key, `=`, and a one-line basic ("...") or literal ('...') string.
const ASSIGNMENT = /(^|[\s{,])(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g;

/** The values of secret keys in a TOML text, top-level, in tables and in inline tables. */
export function secretRanges(text: string): SecretRange[] {
  const ranges: SecretRange[] = [];
  text.split('\n').forEach((line, i) => {
    const comment = commentStart(line);
    const code = comment === undefined ? line : line.slice(0, comment);
    for (const m of code.matchAll(ASSIGNMENT)) {
      const key = m[2] ?? m[3] ?? m[4] ?? '';
      if (!isSecretKey(key)) {
        continue;
      }
      const value = m[5];
      const valueAt = (m.index ?? 0) + m[0].length - value.length;
      if (value.length > 2) {
        ranges.push({ line: i + 1, start: valueAt + 2, end: valueAt + value.length });
      }
    }
  });
  return ranges;
}

/** The text with every secret value replaced by dots of the same quotes, for read-only views. */
export function maskSecrets(text: string): string {
  const byLine = new Map<number, SecretRange[]>();
  for (const r of secretRanges(text)) {
    byLine.set(r.line, [...(byLine.get(r.line) ?? []), r]);
  }
  return text
    .split('\n')
    .map((line, i) => {
      const ranges = byLine.get(i + 1);
      if (!ranges) {
        return line;
      }
      let out = line;
      for (const r of [...ranges].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, r.start - 1) + '••••••' + out.slice(r.end - 1);
      }
      return out;
    })
    .join('\n');
}

/** Where a `#` comment starts in a line, outside strings; undefined when there is none. */
function commentStart(line: string): number | undefined {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') {
        i++;
      } else if (c === quote) {
        quote = undefined;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#') {
      return i;
    }
  }
  return undefined;
}
