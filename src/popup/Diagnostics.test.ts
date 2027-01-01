import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n, t } from '../i18n/i18n';
import { startClientLogging } from '../shared/clientLogging';
import { logger } from '../shared/Logger';
import {
  DEFAULT_LOG_SETTINGS, LOG_LEVELS, LOG_LIMITS, RECORDING_MS,
  type DiagnosticsRequest, type LogEntry, type LogMode, type LogState,
} from '../shared/LogTypes';
import { Diagnostics } from './Diagnostics';
import { downloadLog, logStats } from './LogExporter';

const now = Date.parse('2027-01-01T10:00:00Z');
const id = 'aabbccdd-1234-4720-b101-222233334444';
const row: LogEntry = { time: now, level: 'INFO', operation: 'board.load', stage: 'start', reason: 'initial', id };
const error: LogEntry = {
  ...row, time: now + 100, id: '00000000-0000-4000-8000-000000000001', level: 'ERROR',
  operation: 'column.delete', stage: 'failed', slow: true, durationMs: 2000, status: 500,
};
const empty: LogState = { settings: DEFAULT_LOG_SETTINGS, entries: [], recording: [], recordingUntil: 0 };

class Control extends EventTarget {
  constructor(public textContent = '', public value = '') { super(); }
  checked = false;
  open = false;
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  classList = { toggle: vi.fn() };
  children: (Control | string)[] = [];
  attrs = new Map<string, string>();
  onclick?: () => void;
  onchange?: () => void;
  oninput?: () => void;
  ontoggle?: () => void;
  append(...nodes: (Control | string)[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Control[]) { this.children = nodes; this.value = nodes[0]?.value ?? ''; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  focus() {}
  click() { if (!this.disabled) this.onclick?.(); }
  change(value: string) {
    this.value = value;
    this.onchange?.();
    this.dispatchEvent(new Event('change'));
  }
  text(): string {
    return this.textContent + this.children.map(node => typeof node === 'string' ? node : node.text()).join(' ');
  }
}

function setup(initial: Partial<LogState> = {}) {
  i18n.setLanguageSetting('en');
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, clearInterval }));
  vi.stubGlobal('Option', Control);
  const elements = new Map<string, Control>();
  const el = (key: string) => {
    if (!elements.has(key)) elements.set(key, new Control());
    return elements.get(key)!;
  };
  const link = { href: '', download: '', click: vi.fn() };
  vi.stubGlobal('document', {
    getElementById: el, createElement: (tag: string) => tag === 'a' ? link : new Control(),
  });
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '1.3.2', key: 'PRIVATE' }) } });
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:diagnostics');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const state = { ...empty, ...initial };
  const send = vi.fn(async (request: DiagnosticsRequest) => {
    if (request.settings) state.settings = request.settings;
    if (request.action === 'start') {
      state.recordingUntil = Date.now() + RECORDING_MS;
      state.recording = [error];
    }
    if (request.action === 'stop' || request.action === 'clearRecording') state.recordingUntil = 0;
    if (request.action === 'clearRecording') state.recording = [];
    if (request.action === 'clear') state.entries = [];
    return { ok: true as const, data: state };
  });
  const panel = new Diagnostics(send);
  const updateMode = vi.fn<(mode: LogMode) => void>();
  panel.start(updateMode);
  const click = async (name: string) => {
    el(name).click();
    await Promise.resolve();
  };
  return { panel, click, state, send, el, link, create, revoke, updateMode };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  i18n.setLanguageSetting('auto');
});

describe('diagnostic controls', () => {
  it('switches the popup logger immediately, even when the initial mode read arrives late', async () => {
    const { el, click, updateMode } = setup();
    let resolveMode!: (reply: object) => void;
    const initial = new Promise<object>(resolve => { resolveMode = resolve; });
    const sendMessage = vi.fn((request: { type: string }) =>
      request.type === 'LOG_MODE' ? initial : Promise.resolve({ ok: true }));
    vi.stubGlobal('chrome', { runtime: {
      sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    } });
    const stop = startClientLogging('popup');
    updateMode.mockImplementation(stop.setMode);
    try {
      await Promise.resolve();
      expect(logger.enabled).toBe(false);
      el('logEnabled').checked = true;
      el('logEnabled').change('on');
      await Promise.resolve();
      resolveMode({ ok: true, data: { settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 } });
      await vi.advanceTimersByTimeAsync(0);
      logger.warn('settings.write', 'failed');
      logger.debug('settings.write', 'start');
      await vi.advanceTimersByTimeAsync(0);
      expect(sendMessage).toHaveBeenLastCalledWith({
        type: 'LOG_EVENTS', entries: [expect.objectContaining({ source: 'popup', level: 'WARN' })],
      });

      el('logEnabled').checked = false;
      el('logEnabled').change('off');
      await Promise.resolve();
      expect(logger.enabled).toBe(false);
      await click('logRecord');
      logger.trace('settings.write', 'start');
      await vi.advanceTimersByTimeAsync(0);
      expect(sendMessage).toHaveBeenLastCalledWith({
        type: 'LOG_EVENTS', entries: [expect.objectContaining({ source: 'popup', level: 'TRACE' })],
      });
      await click('logRecord');
      expect(logger.enabled).toBe(false);
    } finally {
      stop();
    }
  });

  it('keeps logging opt-in, sends only known settings and restores the last confirmed settings after errors', async () => {
    const { el, send, panel, updateMode } = setup();
    await Promise.resolve();
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'DIAGNOSTICS', action: 'read' });
    expect(el('logEnabled').checked).toBe(false);
    expect(el('logLevel').children.map(child => (child as Control).value)).toEqual(LOG_LEVELS);
    expect(el('logLimit').children.map(child => Number((child as Control).value))).toEqual(LOG_LIMITS);
    el('logEnabled').checked = true;
    el('logEnabled').change('on');
    expect(el('logSettings').disabled).toBe(true);
    await Promise.resolve();
    el('logLimit').change('500');
    await Promise.resolve();
    el('logLevel').change('TRACE');
    expect(send).toHaveBeenLastCalledWith({
      type: 'DIAGNOSTICS', action: 'configure', settings: { enabled: true, level: 'TRACE', limit: 500 },
    });
    await Promise.resolve();
    send.mockRejectedValueOnce(new Error('PRIVATE'));
    el('logLimit').change('200');
    await Promise.resolve();
    expect(el('logLimit').value).toBe('500');
    expect(updateMode).toHaveBeenLastCalledWith({
      settings: { enabled: true, level: 'TRACE', limit: 500 }, recordingUntil: 0,
    });
    expect(el('logSettings').disabled).toBe(false);
    expect(el('logStatus').text()).toBe(t('popup.log.status.error'));
    i18n.setLanguageSetting('ru');
    panel.refreshLocale();
    expect(el('logStatus').text()).toBe(t('popup.log.status.error'));
    expect(el('logRecord').text()).toBe('Начать');
  });

  it('combines exact level and operation filters with partial random IDs and paginates newest first', async () => {
    const warning = { ...row, level: 'WARN' } as const;
    const { el, click, state } = setup({ entries: [...Array<LogEntry>(50).fill(row), warning, error] });
    await Promise.resolve();
    expect(el('logErrors').text()).toBe('1');
    expect(el('logWarnings').text()).toBe('1');
    expect(el('logSlow').text()).toBe('1');
    expect(el('logRows').children).toHaveLength(0);
    el('logViewer').open = true;
    el('logViewer').ontoggle!();
    expect(el('logRows').children).toHaveLength(40);
    expect((el('logRows').children[0] as Control).text()).toContain('durationMs=2000');
    await click('logMore');
    expect(el('logRows').children).toHaveLength(52);
    el('logFilterLevel').change('WARN');
    el('logFilterOperation').change('board.load');
    el('logSearch').value = ' AABBCC ';
    el('logSearch').oninput!();
    expect(el('logRows').children).toHaveLength(1);
    expect(el('logRows').text()).toContain(id);
    el('logFilterOperation').change('column.delete');
    expect(el('logRows').children).toHaveLength(0);
    await click('logReset');
    state.entries = [error];
    await click('logRefresh');
    expect(el('logRows').children).toHaveLength(1);
    expect(el('logRows').text()).toContain('column.delete');
  });

  it('records independently, stops early, reopens saved data and asks before replacing or clearing it', async () => {
    const { el, send, click, state } = setup({ entries: [row] });
    await Promise.resolve();
    await click('logRecord');
    expect(el('logTimer').text()).toBe('15:00');
    expect(el('logRecording').attrs.get('aria-pressed')).toBe('true');
    expect(el('logEnabled').checked).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(el('logTimer').text()).toBe('14:57');
    await click('logRecord');
    expect(send).toHaveBeenLastCalledWith({ type: 'DIAGNOSTICS', action: 'stop' });
    expect(el('logTimer').hidden).toBe(true);
    await click('logMain');
    expect(el('logErrors').text()).toBe('0');
    await click('logRecording');
    expect(el('logErrors').text()).toBe('1');
    await click('logRecord');
    expect(el('logConfirm').hidden).toBe(false);
    await click('logCancel');
    expect(state.recordingUntil).toBe(0);
    await click('logClear');
    expect(state.recording).toEqual([error]);
    await click('logProceed');
    expect(send).toHaveBeenLastCalledWith({ type: 'DIAGNOSTICS', action: 'clearRecording' });
    expect(state.recording).toEqual([]);
    expect(state.entries).toEqual([row]);
    await click('logMain');
    await click('logClear');
    await click('logProceed');
    expect(send).toHaveBeenLastCalledWith({ type: 'DIAGNOSTICS', action: 'clear' });
    expect(state.entries).toEqual([]);
  });

  it('resumes the countdown from stored time, refreshes once on expiry and stops timers on close', async () => {
    const { el, send, click, panel } = setup({ recordingUntil: now + 2000, recording: [row] });
    await Promise.resolve();
    expect(el('logTimer').text()).toBe('00:02');
    vi.advanceTimersByTime(8000);
    await Promise.resolve();
    expect(el('logTimer').hidden).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    await click('logRecord');
    await click('logProceed');
    expect(el('logTimer').text()).toBe('15:00');
    panel.stop();
    vi.advanceTimersByTime(RECORDING_MS);
    expect(send).toHaveBeenCalledTimes(3);
  });
});

describe('diagnostic downloads', () => {
  it('exports the complete selected source with a strict field allowlist, independent of filters', async () => {
    const untrusted = { ...row, notes: 'PRIVATE', url: 'https://PRIVATE/', secret: 'PRIVATE' };
    const invalid = { ...row, id: '<script>PRIVATE</script>' };
    const { el, click, create, revoke, link } = setup({
      entries: [untrusted, invalid, error], recording: [row],
    });
    await Promise.resolve();
    el('logViewer').open = true;
    el('logViewer').ontoggle!();
    expect(el('logRows').text()).not.toContain('PRIVATE');
    expect(el('logRows').text()).toContain('reason=initial');
    el('logSearch').value = 'PRIVATE';
    el('logSearch').oninput!();
    await click('logJson');
    expect(link).toMatchObject({ href: 'blob:diagnostics', download: expect.stringMatching(/^tasktags-log-.*\.json$/) });
    const json = await (create.mock.calls[0]![0] as Blob).text();
    expect(json).not.toContain('PRIVATE');
    expect(JSON.parse(json)).toEqual({
      version: '1.3.2', log: 'log', exportedAt: new Date(now).toISOString(),
      entries: [row, error], summary: logStats([row, error]),
    });
    await click('logRecording');
    await click('logTxt');
    expect(link.download).toMatch(/^tasktags-recording-.*\.txt$/);
    const text = await (create.mock.calls[1]![0] as Blob).text();
    expect(text).toContain(id);
    expect(text).toContain('reason=initial');
    expect(text).not.toContain(error.id);
    expect(text).not.toContain('PRIVATE');
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('rechecks the export boundary, prevents empty downloads and revokes blob URLs even if clicking fails', async () => {
    const { create, click, link, send, revoke, el } = setup({ entries: [row] });
    await Promise.resolve();
    expect(downloadLog([{ ...row, stage: 'PRIVATE' }], 'entries', 'txt')).toBe(false);
    send.mockRejectedValueOnce(new Error('PRIVATE'));
    await click('logJson');
    expect(el('logStatus').text()).toBe(t('popup.log.status.downloadError'));
    expect(create).not.toHaveBeenCalled();
    link.click.mockImplementationOnce(() => { throw new Error('PRIVATE'); });
    await click('logTxt');
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:diagnostics');
    expect(el('logStatus').text()).toBe(t('popup.log.status.downloadError'));
  });
});
