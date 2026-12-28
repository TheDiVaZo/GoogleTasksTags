import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/i18n';
import { bindDeleteDiagnostics } from './DeleteDiagnostics';

function setup() {
  vi.useFakeTimers();
  const send = vi.fn();
  const panel = { hidden: true };
  const status = { textContent: '', dataset: {}, classList: { toggle: vi.fn() }, scrollIntoView: vi.fn() };
  const save = Object.assign(new EventTarget(), { disabled: false });
  const clear = Object.assign(new EventTarget(), { disabled: false });
  const link = { href: '', download: '', click: vi.fn() };
  const elements = { downloadDeleteLog: save, clearDeleteLog: clear, deleteLogStatus: status, deleteDiagnostics: panel };
  vi.stubGlobal('document', {
    getElementById: (id: keyof typeof elements) => elements[id],
    createElement: () => link,
  });
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '1.3.1', key: 'omit' }) } });
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:log');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  bindDeleteDiagnostics(send);
  return { send, status, panel, save, clear, link, create, revoke };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('deletion diagnostics popup', () => {
  it('only exports the extension version and session entries after a click', async () => {
    const { send, panel, save, clear, link, create, revoke } = setup();
    expect(panel.hidden).toBe(false);
    expect(send).not.toHaveBeenCalled();
    const entries = [{ stage: 'click' }];
    send.mockResolvedValueOnce({ ok: true, data: entries });
    save.dispatchEvent(new Event('click'));
    expect(clear.disabled).toBe(true);
    await Promise.resolve();
    expect(clear.disabled).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'GET_DELETE_LOG' });
    expect(link.click).toHaveBeenCalledOnce();
    expect(link).toMatchObject({ href: 'blob:log', download: 'tasktags-deletion.json' });
    const file = create.mock.calls[0]![0] as Blob;
    expect(file.type).toBe('application/json');
    expect(JSON.parse(await file.text())).toEqual({ version: '1.3.1', entries });
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:log');
  });

  it('does not download an empty log or a failed response', async () => {
    const { send, save, clear, status, link } = setup();
    send.mockResolvedValueOnce({ ok: true, data: [] })
      .mockResolvedValueOnce({ ok: false, error: 'private' })
      .mockRejectedValueOnce(new Error('private'));
    for (const result of ['empty', 'downloadError', 'downloadError']) {
      save.dispatchEvent(new Event('click'));
      await Promise.resolve();
      expect(status.textContent).toBe(t(`popup.deleteLog.${result}`));
      expect(save.disabled || clear.disabled).toBe(false);
    }
    expect(link.click).not.toHaveBeenCalled();
  });

  it('clears only on request without reading the session log', async () => {
    const { send, clear, status, link } = setup();
    send.mockResolvedValueOnce({ ok: true, data: null });
    clear.dispatchEvent(new Event('click'));
    await Promise.resolve();
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'CLEAR_DELETE_LOG' });
    expect(status.textContent).toBe(t('popup.deleteLog.cleared'));
    expect(link.click).not.toHaveBeenCalled();
  });
});
