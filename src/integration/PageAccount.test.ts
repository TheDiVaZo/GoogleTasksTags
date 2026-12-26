import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountObserver, readPageAccount, type PageAccount } from './PageAccount';
import { isTasksRoute } from './PageObserver';

const email = 'work@example.com';
const other = 'home@example.com';
const gaia = '100000000000000000001';
const second = '100000000000000000002';
const site = 'https://tasks.google.com';

class Marker {
  id = '';
  textContent = '';
  constructor(readonly localName: string, readonly attributes: Record<string, string> = {}) {}
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  matches(selector: string) {
    return this.id === 'TasksApp' || this.localName === 'script' ||
      (selector.includes('og-profile-acct') && this.attributes.name === 'og-profile-acct');
  }
  querySelector() { return null; }
  closest() { return null; }
}

function config(overrides: Record<string, unknown> = {}) {
  return 'window.WIZ_global_data = ' + JSON.stringify({
    oPEP7c: email, S06Grb: gaia, W3Yyqf: gaia, qDCSke: gaia, ...overrides,
  }) + ';';
}

function fixture(path = '/tasks/') {
  const root = new Marker('body', { 'data-email': email });
  root.id = 'TasksApp';
  const meta = new Marker('meta', { name: 'og-profile-acct', content: email });
  const script = new Marker('script');
  script.textContent = config();
  const scripts = [script];
  const roots = [root];
  const metas = [meta];
  const querySelectorAll = vi.fn((selector: string) =>
    selector === '#TasksApp' ? roots : selector.startsWith('meta') ? metas : scripts);
  const doc = Object.assign(new EventTarget(), { querySelectorAll });
  const location = { href: site + path };
  const navigation = new EventTarget();
  const win = Object.assign(new EventTarget(), { location, navigation, setInterval, clearInterval });
  const pending: unknown[] = [];
  let dispatch = (_records: unknown[]) => {};
  const disconnect = vi.fn();
  vi.stubGlobal('Element', Marker);
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof dispatch) { dispatch = callback; }
    observe() {}
    takeRecords() { return pending.splice(0); }
    disconnect = disconnect;
  });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const change = { type: 'attributes', target: root, attributeName: 'data-email' };
  const values: (PageAccount | null)[] = [];
  const observer = new AccountObserver(account => values.push(account));
  const navigate = (next: string) => {
    location.href = site + next;
    navigation.dispatchEvent(new Event('currententrychange'));
  };
  const switchDom = (next: string) => {
    root.attributes['data-email'] = meta.attributes.content = next;
    script.textContent = config({ oPEP7c: next, S06Grb: second, W3Yyqf: second, qDCSke: second });
    dispatch([change]);
  };
  return {
    root, roots, meta, metas, scripts, script, change, pending, values, observer, doc, win, location,
    disconnect, querySelectorAll, navigate, switchDom, emit: (record: unknown) => dispatch([record]),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Tasks account evidence', () => {
  it('requires an unambiguous Tasks root and checks Calendar and standalone addresses', () => {
    const { roots, root, metas, meta } = fixture();
    root.attributes['data-email'] = ' WORK@Example.com ';
    expect(readPageAccount()).toEqual({ email, gaia });
    meta.attributes.content = other;
    expect(readPageAccount()).toBeNull();
    metas.length = 0;
    expect(readPageAccount()).toEqual({ email, gaia });
    roots.push(new Marker('div'));
    expect(readPageAccount()).toBeNull();
    roots.pop();
    meta.attributes.content = email;
    metas.push(meta);
    for (const invalid of ['', 'bad', 'foo@foo@bar', 'foo@bar baz']) {
      root.attributes['data-email'] = invalid;
      expect(readPageAccount()).toBeNull();
    }
    roots.length = 0;
    expect(readPageAccount()).toBeNull();
  });

  it('rejects conflicting IDs or addresses but allows a missing or unconfirmed bootstrap ID', () => {
    const { script, scripts } = fixture();
    script.textContent = config({ S06Grb: second });
    expect(readPageAccount()).toBeNull();
    script.textContent = config({ oPEP7c: other });
    expect(readPageAccount()).toBeNull();
    scripts.push(Object.assign(new Marker('script'), { textContent: config() }));
    expect(readPageAccount()).toBeNull();
    scripts.pop();
    for (const ignored of ['', config({ oPEP7c: null }), 'window.WIZ_global_data = {};' + config(),
      'window.WIZ_global_data = fail();', 'broken script ' + gaia]) {
      script.textContent = ignored;
      expect(readPageAccount()).toEqual({ email });
    }
  });

  it('supports account-prefixed Tasks and fullscreen routes, excluding other embeds and origins', () => {
    for (const path of ['/tasks/', '/u/1/tasks/', '/embed/fullscreen', '/u/2/embed/fullscreen/?gm3=enabled']) {
      expect(isTasksRoute(new URL(path, site))).toBe(true);
    }
    for (const path of ['/u/1/embed/sidebar', '/embed/fullscreen-test', '/embed/', 'http://tasks.google.com/',
      'https://calendar.google.com/calendar/u/0/r/tasks']) {
      expect(isTasksRoute(new URL(path, site))).toBe(false);
    }
  });
});

describe('account activation lifetime', () => {
  it('emits null initially, observes marker insertion and ignores unrelated task churn', () => {
    vi.useFakeTimers();
    const { observer, roots, root, emit, values, querySelectorAll } = fixture();
    roots.length = 0;
    observer.start();
    observer.start();
    expect(values).toEqual([null]);
    roots.push(root);
    const mutation = { type: 'childList', target: new Marker('div'), removedNodes: [] };
    emit({ ...mutation, addedNodes: [root] });
    expect(values).toEqual([null, { email, gaia }]);
    querySelectorAll.mockClear();
    emit({ ...mutation, addedNodes: [new Marker('div')] });
    vi.advanceTimersByTime(2000);
    expect(observer.isCurrent(values[1]!)).toBe(true);
    expect(querySelectorAll).not.toHaveBeenCalled();
    observer.stop();
  });

  it('rejects an old caller synchronously before a queued mutation and never revives its object', () => {
    const { observer, pending, values, change, root, emit } = fixture();
    observer.start();
    const initial = values[0]!;
    root.attributes['data-email'] = other;
    pending.push(change);
    expect(observer.isCurrent(initial)).toBe(false);
    expect(values.at(-1)).toBeNull();
    root.attributes['data-email'] = email;
    emit(change);
    expect(values.at(-1)).toEqual(initial);
    expect(observer.isCurrent(initial)).toBe(false);
    expect(observer.isCurrent(values.at(-1)!)).toBe(true);
    observer.stop();
  });

  it.each(['/u/1/tasks/', '/tasks/?authuser=1', '/u/1/embed/fullscreen/'])(
    'blocks stale account data while the address at %s is ahead of the DOM', next => {
      const { observer, values, navigate, switchDom, win } = fixture();
      observer.start();
      navigate(next);
      win.dispatchEvent(new Event('focus'));
      expect(values).toEqual([{ email, gaia }, null]);
      switchDom(other);
      expect(values.at(-1)).toEqual({ email: other, gaia: second });
      navigate('/u/1/embed/sidebar');
      expect(values.at(-1)).toBeNull();
      observer.stop();
    },
  );

  it('waits for the URL to catch up if Google replaces the signed-in document markers first', () => {
    const { observer, values, script, root, meta, emit, change, navigate } = fixture('/u/0/tasks/');
    observer.start();
    root.attributes['data-email'] = meta.attributes.content = other;
    script.textContent = config({ oPEP7c: other, S06Grb: second, W3Yyqf: second, qDCSke: second, QrtxK: '1' });
    emit(change);
    expect(values.at(-1)).toBeNull();
    navigate('/u/1/tasks/');
    expect(values.at(-1)).toMatchObject({ email: other, gaia: second });
    navigate('/u/0/tasks/');
    expect(values.at(-1)).toBeNull();
    observer.stop();
  });

  it('checks a changed URL immediately before sending, with polling as a fallback', () => {
    vi.useFakeTimers();
    const { observer, values, location } = fixture();
    observer.start();
    location.href += '?authuser=1';
    expect(observer.isCurrent(values[0]!)).toBe(false);
    expect(values.at(-1)).toBeNull();
    location.href = site + '/tasks/?authuser=' + encodeURIComponent(email);
    vi.advanceTimersByTime(600);
    expect(values.at(-1)).toEqual({ email, gaia });
    observer.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks markers on visibility changes and invalidates bfcache and stopped sessions', () => {
    const { observer, values, doc, win, meta, disconnect } = fixture();
    observer.start();
    meta.attributes.content = other;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(values.at(-1)).toBeNull();
    meta.attributes.content = email;
    win.dispatchEvent(new Event('focus'));
    const original = values.at(-1)!;
    win.dispatchEvent(new Event('pagehide'));
    win.dispatchEvent(new Event('focus'));
    expect(values.at(-1)).toBeNull();
    win.dispatchEvent(new Event('pageshow'));
    expect(observer.isCurrent(original)).toBe(false);
    expect(observer.isCurrent(values.at(-1)!)).toBe(true);
    const count = values.length;
    observer.stop();
    expect(observer.isCurrent(values.at(-1)!)).toBe(false);
    win.dispatchEvent(new Event('pageshow'));
    expect(values).toHaveLength(count);
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
