import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/i18n';
import { DefaultListSetting } from '../popup/DefaultListSetting';

const lists = [{ id: 'first', title: 'Shared' }, { id: 'second', title: 'Shared' }];

function setup() {
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, data: lists });
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  vi.stubGlobal('Option', class {
    constructor(readonly text: string, readonly value: string) {}
  });
  const select = Object.assign(new EventTarget(), { value: '', disabled: true, replaceChildren: vi.fn() });
  const retry = Object.assign(new EventTarget(), { textContent: '', hidden: true });
  const controls = { defaultListSelect: select, retryDefaultList: retry, defaultListHint: {} };
  vi.stubGlobal('document', { getElementById: (id: keyof typeof controls) => controls[id] });
  const save = vi.fn();
  const setting = new DefaultListSetting(save);
  return { setting, select, retry, save, sendMessage };
}

describe('default list setting', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches only lists, distinguishes identical names by ID and uses the latest setting', async () => {
    const { setting, select, save, sendMessage } = setup();
    const ready = setting.load();
    setting.render('second');
    await ready;
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'FETCH_TASK_LISTS' });
    expect(select.replaceChildren).toHaveBeenLastCalledWith(
      { text: t('popup.setting.defaultList.auto'), value: '' },
      { text: 'Shared', value: 'first' }, { text: 'Shared', value: 'second' },
    );
    expect(select.value).toBe('second');
    setting.render('removed');
    expect(select.value).toBe('');
    expect(save).not.toHaveBeenCalled();
    select.value = 'first';
    select.dispatchEvent(new Event('change'));
    expect(save).toHaveBeenCalledExactlyOnceWith('first');
  });

  it('keeps the previous ID on request failure and only signs in after a click', async () => {
    const { setting, select, retry, save, sendMessage } = setup();
    setting.render('second');
    sendMessage.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: false, code: 'AUTH_REQUIRED' })
      .mockResolvedValueOnce({ ok: true, data: { authenticated: true } });
    await setting.load();
    expect(select.disabled).toBe(true);
    expect(retry.textContent).toBe(t('auth.banner.retry'));
    await setting.load();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(retry.textContent).toBe(t('auth.banner.sign_in'));
    retry.dispatchEvent(new Event('click'));
    await vi.waitFor(() => expect(select.value).toBe('second'));
    expect(sendMessage).toHaveBeenNthCalledWith(3, { type: 'AUTH_SIGN_IN' });
    expect(save).not.toHaveBeenCalled();
  });
});
