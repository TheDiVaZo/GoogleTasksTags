import { acceptsEvent, accountSender, type AccountBinding } from './account';
import { logger, watchRuntimeErrors } from './Logger';
import { DEFAULT_LOG_SETTINGS, LOG_LEVELS, type LogEntry, type LogMode } from './LogTypes';

type ModeChange = AccountBinding & { type: 'LOG_MODE_CHANGED'; mode: LogMode };

/** Transport only allowlisted events. Bind to the current session, including
 * the initial read, so a response from the previous account can't enable logging. */
export function startClientLogging(source: 'popup' | 'content') {
  const send = accountSender();
  let closed = false;
  let mode: LogMode | undefined;
  let pending: LogEntry[] = [];
  let scheduled = false;

  function flush() {
    scheduled = false;
    if (closed || !mode || !pending.length) return;
    const { recordingUntil, settings } = mode;
    const entries = pending.filter(entry => entry.time < recordingUntil ||
      (settings.enabled && LOG_LEVELS.indexOf(entry.level) <= LOG_LEVELS.indexOf(settings.level)));
    pending = [];
    if (entries.length) void send({ type: 'LOG_EVENTS', entries }).catch(() => {});
  }

  const disconnect = logger.connect(entry => {
    if (pending.length < 100) pending.push(entry);
    if (mode && pending.length === 100) return flush();
    if (!mode || scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  }, source);
  const stopErrors = watchRuntimeErrors(window, () => logger);
  const apply = (next: LogMode) => {
    if (closed) return;
    mode = next;
    logger.setMode(next);
    flush();
  };
  const update = (event: ModeChange) => {
    if (!closed && event.type === 'LOG_MODE_CHANGED' && acceptsEvent(event)) apply(event.mode);
  };
  chrome.runtime.onMessage.addListener(update);
  void send<LogMode>({ type: 'LOG_MODE' }).then(reply => {
    if (closed || mode) return;
    apply(reply?.ok ? reply.data : { settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 });
  }).catch(() => {
    if (!closed && !mode) apply({ settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 });
  });

  const stop = () => {
    if (closed) return;
    flush();
    closed = true;
    pending = [];
    stopErrors();
    disconnect();
    chrome.runtime.onMessage.removeListener(update);
  };
  // The popup is not a content tab and does not receive tabs.sendMessage.
  return Object.assign(stop, { setMode: apply });
}
