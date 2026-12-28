import { t } from '../i18n/i18n';
import type { accountSender } from '../shared/account';
import type { DeleteLogEntry } from '../shared/deleteDiagnostics';

function download(entries: DeleteLogEntry[]): void {
  const version = chrome.runtime.getManifest().version;
  const data = JSON.stringify({ version, entries }, null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tasktags-deletion.json';
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function bindDeleteDiagnostics(send: ReturnType<typeof accountSender>): void {
  const save = document.getElementById('downloadDeleteLog') as HTMLButtonElement;
  const clear = document.getElementById('clearDeleteLog') as HTMLButtonElement;
  const status = document.getElementById('deleteLogStatus')!;

  function report(key: string, error = false) {
    status.dataset.i18n = key;
    status.textContent = t(key);
    status.classList.toggle('is-error', error);
    status.scrollIntoView({ block: 'nearest' });
  }

  async function run(action: 'download' | 'clear') {
    save.disabled = clear.disabled = true;
    try {
      if (action === 'clear') {
        const result = await send({ type: 'CLEAR_DELETE_LOG' });
        if (!result.ok) return report('popup.deleteLog.clearError', true);
        return report('popup.deleteLog.cleared');
      }

      const result = await send<DeleteLogEntry[]>({ type: 'GET_DELETE_LOG' });
      if (!result.ok) return report('popup.deleteLog.downloadError', true);
      if (!result.data.length) return report('popup.deleteLog.empty');
      download(result.data);
      report('popup.deleteLog.started');
    } catch {
      report(action === 'clear' ? 'popup.deleteLog.clearError' : 'popup.deleteLog.downloadError', true);
    } finally {
      save.disabled = clear.disabled = false;
    }
  }

  save.addEventListener('click', () => void run('download'));
  clear.addEventListener('click', () => void run('clear'));
  document.getElementById('deleteDiagnostics')!.hidden = false;
}
