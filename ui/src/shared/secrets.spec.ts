import { isSecretKey, maskSecrets, secretRanges } from './secrets';

describe('secrets', () => {
  it('tells which keys hold a secret', () => {
    for (const key of ['password', 'auth_password', 'priv_password', 'token', 'community', 'client_secret']) {
      expect(isSecretKey(key)).toBe(true);
    }
    for (const key of ['password_file', 'auth_password_file', 'allow_plaintext_password', 'user', 'user_private_key', 'endpoint']) {
      expect(isSecretKey(key)).toBe(false);
    }
  });

  it('finds secret values in inline tables, tables and quoted keys', () => {
    const text = [
      '[[device]]',
      'protocol_address = { endpoint = "opc.tcp://x:4840", user = "op", password = "s3cr#t", password_file = "pw" }',
      'community = \'public\'',
      '"token" = "a\\"b"   # password = "not this"',
      'password = ""',
    ].join('\n');
    const lines = text.split('\n');
    const values = secretRanges(text).map(r => lines[r.line - 1].slice(r.start - 1, r.end - 1));
    expect(values).toEqual(['s3cr#t', 'public', 'a\\"b']);
  });

  it('masks secret values for read-only views', () => {
    const text = 'protocol_address = { user = "op", password = "hunter2" }\n# password = "comment"\npassword_file = "pw"';
    expect(maskSecrets(text)).toBe('protocol_address = { user = "op", password = "••••••" }\n# password = "comment"\npassword_file = "pw"');
  });
});
