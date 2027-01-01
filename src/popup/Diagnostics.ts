import { i18n, t } from '../i18n/i18n';
import type { BackgroundResponse } from '../shared/messages';
import {
  LOG_LEVELS, LOG_LIMITS, RECORDING_LIMIT, RECORDING_MS, sanitizeLogSettings,
  type DiagnosticsRequest, type LogMode, type LogState,
} from '../shared/LogTypes';
import { cleanEntries, detailsText, downloadLog, logStats, type LogFormat, type LogSource } from './LogExporter';

type Action = DiagnosticsRequest['action'];
type Confirmation = 'clear' | 'clearRecording' | 'start';
const PAGE_SIZE = 40;
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);

function choices(select: HTMLSelectElement, values: readonly (string | number)[], all?: string): void {
  const previous = select.value;
  const options = values.map(value => new Option(String(value), String(value)));
  if (all) options.unshift(new Option(all, ''));
  select.replaceChildren(...options);
  if (options.some(option => option.value === previous)) select.value = previous;
}

export class Diagnostics {
  private readonly enabled = el<HTMLInputElement>('logEnabled');
  private readonly level = el<HTMLSelectElement>('logLevel');
  private readonly limit = el<HTMLSelectElement>('logLimit');
  private readonly filterLevel = el<HTMLSelectElement>('logFilterLevel');
  private readonly filterOperation = el<HTMLSelectElement>('logFilterOperation');
  private readonly search = el<HTMLInputElement>('logSearch');
  private readonly viewer = el<HTMLDetailsElement>('logViewer');
  private state?: LogState;
  private updateMode?: (mode: LogMode) => void;
  private source: LogSource = 'entries';
  private confirm?: Confirmation;
  private timer?: number;
  private shown = PAGE_SIZE;
  private busy = false;
  private closed = false;
  private statusKey = '';

  constructor(private readonly send: (request: DiagnosticsRequest) => Promise<BackgroundResponse<LogState>>) {}

  start(updateMode: (mode: LogMode) => void): void {
    this.updateMode = updateMode;
    choices(this.level, LOG_LEVELS);
    choices(this.limit, LOG_LIMITS);
    for (const control of [this.enabled, this.level, this.limit]) {
      control.addEventListener('change', () => void this.request('configure'));
    }
    button('logRefresh').onclick = () => void this.request('read');
    button('logMain').onclick = () => this.select('entries');
    button('logRecording').onclick = () => this.select('recording');
    button('logRecord').onclick = () => {
      if (this.recording) void this.request('stop');
      else if (this.state?.recording.length) this.ask('start');
      else void this.request('start');
    };
    button('logJson').onclick = () => void this.request('read', 'json');
    button('logTxt').onclick = () => void this.request('read', 'txt');
    button('logClear').onclick = () => this.ask(this.source === 'entries' ? 'clear' : 'clearRecording');
    button('logCancel').onclick = () => this.ask();
    button('logProceed').onclick = () => {
      const action = this.confirm;
      this.ask();
      if (action) void this.request(action);
    };
    this.viewer.ontoggle = () => this.renderEntries();
    this.search.oninput = this.filterLevel.onchange = this.filterOperation.onchange = () => this.renderEntries();
    button('logReset').onclick = () => this.resetFilters();
    button('logMore').onclick = () => this.renderEntries(this.shown + PAGE_SIZE);
    void this.request('read');
  }

  stop(): void {
    this.closed = true;
    window.clearInterval(this.timer);
  }

  private get recording(): boolean {
    return (this.state?.recordingUntil ?? 0) > Date.now();
  }

  private get entries() {
    return this.state?.[this.source] ?? [];
  }

  private async request(action: Action, format?: LogFormat): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    this.renderControls();
    this.report('loading');
    try {
      const request: DiagnosticsRequest = { type: 'DIAGNOSTICS', action };
      if (action === 'configure') {
        request.settings = sanitizeLogSettings({
          enabled: this.enabled.checked, level: this.level.value, limit: Number(this.limit.value),
        });
      }
      const result = await this.send(request);
      if (this.closed) return;
      if (!result.ok) throw new Error();
      const { entries, recording, settings, recordingUntil } = result.data;
      if (!Array.isArray(entries) || !Array.isArray(recording) || !settings ||
          !Number.isSafeInteger(recordingUntil)) throw new Error();
      const initial = !this.state;
      this.state = {
        settings: sanitizeLogSettings(settings), recordingUntil,
        entries: cleanEntries(entries), recording: cleanEntries(recording),
      };
      // The worker notifies content scripts through tabs.sendMessage. This
      // popup needs the mode from its own confirmed command or refresh.
      this.updateMode?.({ settings: this.state.settings, recordingUntil });
      if (action === 'start' || action === 'stop' || (initial && this.recording)) this.source = 'recording';
      if (action === 'start') this.resetFilters();
      if (format) {
        const downloaded = downloadLog(this.entries, this.source, format);
        this.report(downloaded ? 'downloaded' : 'empty');
      } else {
        this.report(action === 'read' ? (initial ? '' : 'refreshed') : action);
      }
    } catch {
      if (!this.closed) this.report(format ? 'downloadError' : 'error', true);
    } finally {
      this.busy = false;
      if (!this.closed) this.render();
    }
  }

  private report(key: string, error = false): void {
    this.statusKey = key;
    el('logStatus').textContent = key ? t(`popup.log.status.${key}`) : '';
    el('logStatus').classList.toggle('is-error', error);
  }

  private select(source: LogSource): void {
    if (this.source === source) return;
    this.source = source;
    this.report('');
    this.resetFilters();
    this.render();
  }

  private ask(action?: Confirmation): void {
    const origin = this.confirm === 'start' ? 'logRecord' : 'logClear';
    this.confirm = action;
    this.renderControls();
    button(action ? 'logCancel' : origin).focus();
  }

  private renderControls(): void {
    const blocked = this.busy || !!this.confirm;
    const disabled = blocked || !this.state;
    el<HTMLFieldSetElement>('logSettings').disabled = disabled;
    button('logRefresh').disabled = blocked;
    button('logRecord').disabled = disabled;
    button('logRecord').textContent = t(this.recording ? 'popup.log.stop' : 'popup.log.start');
    button('logMain').disabled = button('logRecording').disabled = disabled;
    button('logMain').setAttribute('aria-pressed', String(this.source === 'entries'));
    button('logRecording').setAttribute('aria-pressed', String(this.source === 'recording'));
    for (const id of ['logJson', 'logTxt', 'logClear']) button(id).disabled = disabled || !this.entries.length;
    el('logConfirm').hidden = !this.confirm;
    if (this.confirm) {
      el('logQuestion').textContent = t(`popup.log.question.${this.confirm}`);
      button('logProceed').textContent = t(this.confirm === 'start' ? 'popup.log.replace' : 'popup.log.clear');
    }
  }

  private updateTimer(): void {
    const seconds = Math.ceil(((this.state?.recordingUntil ?? 0) - Date.now()) / 1000);
    const timer = el('logTimer');
    timer.hidden = seconds <= 0;
    if (seconds > 0) {
      timer.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
    } else if (this.timer !== undefined && !this.busy && !this.confirm) {
      window.clearInterval(this.timer);
      this.timer = undefined;
      void this.request('read');
    }
  }

  refreshLocale(): void {
    if (this.statusKey) el('logStatus').textContent = t(`popup.log.status.${this.statusKey}`);
    this.render();
  }

  private render(): void {
    this.renderControls();
    el('logRecordHint').textContent = t('popup.log.recordHint', {
      minutes: RECORDING_MS / 60_000, limit: RECORDING_LIMIT,
    });
    if (!this.state) return;
    const { enabled, level, limit } = this.state.settings;
    this.enabled.checked = enabled;
    this.level.value = level;
    this.limit.value = String(limit);
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.updateTimer();
    if (this.recording) this.timer = window.setInterval(() => this.updateTimer(), 1000);

    const { count, errors, warnings, slow, bytes } = logStats(this.entries);
    el('logTotals').textContent = t('popup.log.totals', {
      count, limit: this.source === 'recording' ? RECORDING_LIMIT : limit,
      bytes: bytes.toLocaleString(i18n.getIntlLocale()),
    });
    el('logErrors').textContent = String(errors);
    el('logWarnings').textContent = String(warnings);
    el('logSlow').textContent = String(slow);
    choices(this.filterLevel, LOG_LEVELS, t('popup.log.allLevels'));
    const operations = [...new Set(this.entries.map(entry => entry.operation))].sort();
    choices(this.filterOperation, operations, t('popup.log.allOperations'));
    this.renderEntries();
  }

  private resetFilters(): void {
    this.search.value = this.filterLevel.value = this.filterOperation.value = '';
    this.renderEntries();
  }

  private renderEntries(shown = PAGE_SIZE): void {
    const rows = el('logRows');
    if (!this.viewer.open) {
      rows.replaceChildren();
      return;
    }
    const id = this.search.value.trim().toLowerCase();
    const level = this.filterLevel.value;
    const operation = this.filterOperation.value;
    const matches = this.entries.filter(entry =>
      (!level || entry.level === level) && (!operation || entry.operation === operation) && entry.id.includes(id));
    const date = new Intl.DateTimeFormat(i18n.getIntlLocale(), { dateStyle: 'short', timeStyle: 'medium' });
    const page = matches.slice(-shown).reverse().map(entry => {
      const row = document.createElement('li');
      const header = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = entry.level;
      label.dataset.level = entry.level;
      header.append(label, date.format(entry.time));
      if (entry.slow) header.append(t('popup.log.slowEvent'));
      const event = document.createElement('code');
      event.textContent = `${entry.operation} · ${entry.stage}`;
      const details = document.createElement('code');
      details.textContent = detailsText(entry);
      const trace = document.createElement('code');
      trace.textContent = entry.id;
      row.append(header, event, details, trace);
      return row;
    });
    rows.replaceChildren(...page);
    if (shown === PAGE_SIZE) rows.scrollTop = 0;
    rows.hidden = !page.length;
    this.shown = shown;
    button('logMore').hidden = matches.length <= shown;
    button('logReset').disabled = !(level || operation || this.search.value);
    el('logMatches').textContent = !this.entries.length ? t('popup.log.status.empty')
      : t('popup.log.matches', { count: page.length, total: matches.length });
  }
}
