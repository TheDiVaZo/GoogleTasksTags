import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/i18n';
import { accountSender } from '../shared/account';
import { PopupAccount } from './PopupAccount';

const email = 'a@example.test';
const binding = { accountId: 'owner-a', sessionId: 'session' };

class Element extends EventTarget {
  hidden = true;
  textContent = '';
  close = vi.fn();
  click() { this.dispatchEvent(new Event('click')); }
}

async function setup(tabs = [{ id: 8 }]) {
  vi.useFakeTimers();
  const elements = {
    accountEmail: new Element(), accountMessage: new Element(), accountAction: new Element(),
    accountGate: new Element(), popupContent: new Element(), popupFooter: new Element(),
    openTasksBtn: new Element(), tagDialog: new Element(),
  };
  elements.accountGate.hidden = false;
  vi.stubGlobal('document', { getElementById: (id: keyof typeof elements) => elements[id] });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { close: vi.fn(), setTimeout, clearTimeout }));
  let receive!: (state: unknown) => void;
  let disconnect!: () => void;
  const postMessage = vi.fn();
  const connect = vi.fn(() => ({
    onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } },
    postMessage,
  }));
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, data: [] });
  vi.stubGlobal('chrome', {
    tabs: { query: vi.fn().mockResolvedValue(tabs), create: vi.fn(), connect },
    runtime: { sendMessage },
  });
  const ready = vi.fn(() => accountSender());
  await new PopupAccount(ready).start();
  return { ...elements, ready, receive, disconnect, sendMessage, postMessage, connect };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('popup account', () => {
  it('only offers to open Tasks when the active tab is unavailable', async () => {
    const ui = await setup([]);
    expect(ui.connect).not.toHaveBeenCalled();
    expect(ui.ready).not.toHaveBeenCalled();
    expect(ui.accountMessage.textContent).toBe(t('account.unavailable'));
    expect(ui.accountAction.textContent).toBe(t('account.open'));
    ui.accountAction.click();
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://tasks.google.com/' });
  });

  it('waits for the Calendar child frame without assuming a top-level Tasks document', async () => {
    const ui = await setup();
    expect(ui.connect).toHaveBeenCalledWith(8, { name: 'tasktags-popup' });
    vi.advanceTimersByTime(1500);
    expect(ui.accountAction.textContent).toBe(t('account.open'));
    expect(ui.ready).not.toHaveBeenCalled();
    ui.receive({ email, pending: true });
    expect(ui.accountEmail.textContent).toBe(email);
    expect(ui.accountAction.hidden).toBe(true);
    ui.receive({ email, error: 'wrong account' });
    expect(ui.accountMessage.textContent).toBe('wrong account');
    expect(ui.accountAction.hidden).toBe(false);
    expect(ui.popupContent.hidden).toBe(true);
    expect(ui.popupFooter.hidden).toBe(true);
    ui.accountAction.click();
    expect(ui.postMessage).toHaveBeenCalledWith({ type: 'CONNECT_ACCOUNT', email });
    expect(ui.accountAction.hidden).toBe(true);
    expect(ui.sendMessage).not.toHaveBeenCalled();
    expect(ui.ready).not.toHaveBeenCalled();
  });

  it('borrows the verified session once and never releases the content script’s session', async () => {
    const ui = await setup();
    ui.receive({ email, binding });
    ui.receive({ email, binding: { ...binding } });
    expect(ui.ready).toHaveBeenCalledTimes(1);
    expect(ui.popupContent.hidden).toBe(false);
    expect(ui.popupFooter.hidden).toBe(false);
    expect(ui.accountGate.hidden).toBe(true);
    const send = ui.ready.mock.results[0]!.value;
    await send({ type: 'FETCH_TASK_LISTS' });
    expect(ui.sendMessage).toHaveBeenCalledWith({ type: 'FETCH_TASK_LISTS', ...binding });
    window.dispatchEvent(new Event('pagehide'));
    expect(await send({ type: 'GET_TAGS' })).toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' });
    expect(ui.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    { email: '' }, { email, pending: true }, { email: 'b@example.test', binding },
    { email, binding: { ...binding, sessionId: 'next' } },
    { email, binding: { ...binding, accountId: 'owner-b' } },
  ])('closes on a page or session change and ignores late replies', async state => {
    const ui = await setup();
    ui.receive({ email, binding });
    ui.receive(state);
    ui.receive({ email, binding });
    expect(ui.popupContent.hidden).toBe(true);
    expect(ui.popupFooter.hidden).toBe(true);
    expect(ui.tagDialog.close).toHaveBeenCalledOnce();
    expect(window.close).toHaveBeenCalledOnce();
    expect(ui.ready).toHaveBeenCalledTimes(1);
    expect(ui.sendMessage).not.toHaveBeenCalled();
  });

  it('rejects a pending response if the Tasks frame disconnected', async () => {
    const ui = await setup();
    ui.receive({ email, binding });
    const response = ui.ready.mock.results[0]!.value({ type: 'GET_TAGS' });
    ui.disconnect();
    expect(ui.popupContent.hidden).toBe(true);
    expect(window.close).toHaveBeenCalledOnce();
    await expect(response).resolves.toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' });
  });

  it('closes when the worker detects a different account', async () => {
    const ui = await setup();
    ui.receive({ email, binding });
    ui.sendMessage.mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_MISMATCH', error: 'changed' });
    await ui.ready.mock.results[0]!.value({ type: 'GET_TAGS' });
    expect(ui.popupContent.hidden).toBe(true);
    expect(window.close).toHaveBeenCalledOnce();
  });
});
