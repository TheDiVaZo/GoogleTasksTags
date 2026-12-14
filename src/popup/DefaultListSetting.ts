import { t } from '../i18n/i18n';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import type { GoogleTaskList } from '../shared/types';

type ListState =
  | { kind: 'loading' }
  | { kind: 'ready'; lists: GoogleTaskList[] }
  | { kind: 'error'; signIn: boolean };

export class DefaultListSetting {
  private readonly select = document.getElementById('defaultListSelect') as HTMLSelectElement;
  private readonly hint = document.getElementById('defaultListHint')!;
  private readonly retry = document.getElementById('retryDefaultList') as HTMLButtonElement;
  private state: ListState = { kind: 'loading' };
  private selectedId = '';

  constructor(save: (id: string) => void) {
    this.select.addEventListener('change', () => {
      if (!this.select.disabled) save(this.select.value);
    });
    this.retry.addEventListener('click', () => {
      if (this.state.kind === 'error') void this.load(this.state.signIn);
    });
  }

  async load(signIn = false): Promise<void> {
    this.state = { kind: 'loading' };
    this.render(this.selectedId);
    try {
      if (signIn) {
        const auth: BackgroundResponse = await chrome.runtime.sendMessage(
          { type: 'AUTH_SIGN_IN' } satisfies BackgroundRequest,
        );
        if (!auth.ok) {
          this.state = { kind: 'error', signIn: auth.code === 'AUTH_REQUIRED' };
          return;
        }
      }
      const response: BackgroundResponse<GoogleTaskList[]> = await chrome.runtime.sendMessage(
        { type: 'FETCH_TASK_LISTS' } satisfies BackgroundRequest,
      );
      this.state = response.ok
        ? { kind: 'ready', lists: response.data }
        : { kind: 'error', signIn: response.code === 'AUTH_REQUIRED' };
    } catch {
      this.state = { kind: 'error', signIn: false };
    } finally {
      this.render(this.selectedId);
    }
  }

  render(selectedId: string): void {
    this.selectedId = selectedId;
    const state = this.state;
    this.select.hidden = state.kind === 'error';
    this.select.disabled = state.kind !== 'ready';
    this.retry.hidden = state.kind !== 'error';
    if (state.kind === 'error') {
      this.hint.textContent = t('popup.setting.defaultList.error');
      this.retry.textContent = t(state.signIn ? 'auth.banner.sign_in' : 'auth.banner.retry');
      return;
    }
    this.hint.textContent = t('popup.setting.defaultList.desc');
    if (state.kind === 'loading') {
      this.select.replaceChildren(new Option(t('popup.setting.defaultList.loading'), ''));
      return;
    }

    this.select.replaceChildren(
      new Option(t('popup.setting.defaultList.auto'), ''),
      ...state.lists.map(list => new Option(list.title || t('task.default_list'), list.id)),
    );
    // A synced list ID can belong to another account. Only explicit choices update storage.
    const selected = state.lists.find(list => list.id === selectedId);
    this.select.value = selected?.id ?? '';
    this.select.title = selected?.title ?? '';
  }
}
