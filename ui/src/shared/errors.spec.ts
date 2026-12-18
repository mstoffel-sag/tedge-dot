import { alertFailure, errorText } from './errors';

describe('errorText', () => {
  it("is an error's message", () => {
    expect(errorText(new Error('Not a namespace file.'))).toBe('Not a namespace file.');
    expect(errorText(new TypeError('Failed to fetch'))).toBe('Failed to fetch');
  });

  it("is the server's message for a refused request", () => {
    const refused = { res: { status: 403, statusText: 'Forbidden' }, data: { error: 'security/Forbidden', message: 'Access is denied' } };
    expect(errorText(refused)).toBe('Access is denied');
    expect(errorText({ res: { status: 502 }, data: 'Bad gateway' })).toBe('Bad gateway');
  });

  it('is the HTTP status when the server says nothing', () => {
    expect(errorText({ res: { status: 403, statusText: 'Forbidden' }, data: null })).toBe('HTTP 403 Forbidden');
    expect(errorText({ res: { status: 500, statusText: '' }, data: {} })).toBe('HTTP 500');
  });

  it('never says [object Object]', () => {
    expect(errorText({})).toBe('The request failed.');
    expect(errorText({ data: { message: ' ' } })).toBe('The request failed.');
    expect(errorText('cancelled')).toBe('cancelled');
    expect(errorText(undefined)).toBe('undefined');
  });
});

describe('alertFailure', () => {
  const alerts = () => {
    const shown: string[] = [];
    return { shown, alert: { danger: (text: string) => shown.push(`danger: ${text}`), addServerFailure: (e: unknown) => shown.push(`server: ${errorText(e)}`) } };
  };

  it("shows an error's own message", () => {
    const { shown, alert } = alerts();
    alertFailure(alert, new Error('Nothing was sent: try again.'));
    expect(shown).toEqual(['danger: Nothing was sent: try again.']);
  });

  it('leaves a refused request to the shell, which shows the server\'s answer', () => {
    const { shown, alert } = alerts();
    alertFailure(alert, { res: { status: 403 }, data: { message: 'Access is denied' } });
    expect(shown).toEqual(['server: Access is denied']);
  });
});
