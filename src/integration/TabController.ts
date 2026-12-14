import {
  DEFAULT_TABS, resolveStartupTab,
  type NativeTabId, type StartupTab, type TabId, type TabPreference,
} from '../settings/tabs';
import type { ExtensionTab } from '../shared/types';

interface TabHost {
  current(): NativeTabId | null;
  activate(id: NativeTabId): boolean;
  ready(): boolean;
  highlight(id: TabId | null, waitingForBoard: boolean): void;
  show(tab: ExtensionTab): void;
  remember(id: TabId): void;
  failed(native: NativeTabId): void;
}

const SWITCH_TIMEOUT_MS = 5000;

/** Keep the committed workspace stable when the Starred preference changes mid-switch. */
interface TabTarget {
  native: NativeTabId;
  workspace: ExtensionTab;
}

/** The selected sidebar item can differ from both the visible workspace and Google's current tab. */
export class TabController {
  private tabs: readonly TabPreference[] = DEFAULT_TABS;
  private startup: StartupTab = 'google';
  private replaceStarredBoard = true;
  private active: TabTarget | null = null;
  private requested: TabTarget | null = null;
  private inFlight: NativeTabId | null = null;
  private waitForBoard = false;
  private timer?: number;

  constructor(private readonly host: TabHost) {}

  get selected(): TabId | null {
    const target = this.requested ?? this.active;
    return target?.workspace ?? target?.native ?? null;
  }

  get customTab(): ExtensionTab {
    return this.active?.workspace ?? null;
  }

  configure(tabs: readonly TabPreference[], startup: StartupTab, replaceStarredBoard: boolean): void {
    const selected = this.selected;
    const wasVisible = this.tabs.some(tab => tab.id === selected && tab.visible);
    const rememberNow = this.startup !== 'last' && startup === 'last';
    const starredChanged = this.replaceStarredBoard !== replaceStarredBoard;
    this.tabs = tabs;
    this.startup = startup;
    this.replaceStarredBoard = replaceStarredBoard;
    if (selected && wasVisible && !this.visible(selected)) {
      this.select(this.firstVisible());
    } else if (starredChanged && selected === 'starred' && this.visible(selected)) {
      this.select(selected);
    } else if (rememberNow && !this.requested && selected && this.visible(selected)) {
      this.host.remember(selected);
    }
  }

  /** Called once when the original sidebar has mounted and preferences have loaded. */
  start(last: TabId | null): void {
    const native = this.host.current();
    // Google sometimes mounts both buttons before marking either one current.
    if (!native && this.startup === 'google') return;
    const id = resolveStartupTab(this.tabs, this.startup, native ?? 'all', last);
    this.active = native && { native, workspace: null };
    this.request(id, true);
  }

  select(id: TabId): void {
    if (!this.visible(id)) return;
    this.request(id, this.waitForBoard || this.inFlight !== null);
  }

  /** A native date dialog may need All Tasks even if its sidebar button is hidden. */
  showNativeWorkspace(): void {
    this.cancel();
    this.active = { native: this.host.current() ?? 'all', workspace: null };
    this.host.highlight(this.active.native, false);
    this.host.show(null);
  }

  /** Reconcile Google's delayed selection and full sidebar replacements. */
  sync(): void {
    const native = this.host.current();
    const target = this.requested;
    if (!target) {
      if (!native || native === this.active?.native) return;
      // Google initiated a view change, for example through browser history.
      this.request(this.visible(native) ? native : this.firstVisible(), true);
      return;
    }

    // Wait for the previous Google click to settle before issuing the next.
    if (this.inFlight && this.inFlight !== native) return;
    this.inFlight = null;
    const required = target.native;
    if (native !== required) {
      this.inFlight = required;
      if (!this.host.activate(required)) this.inFlight = null;
      if (this.host.current() !== required) return;
      this.inFlight = null;
    }
    if (this.waitForBoard && !this.host.ready()) return;
    this.finish(target);
  }

  stop(): void {
    this.cancel();
    this.active = null;
    this.host.highlight(null, false);
  }

  private resolve(id: TabId): TabTarget {
    if (id === 'all' || (id === 'starred' && !this.replaceStarredBoard)) {
      return { native: id, workspace: null };
    }
    return { native: 'all', workspace: id };
  }

  private request(id: TabId, wait: boolean): void {
    const target = this.resolve(id);
    if (target.native === this.requested?.native && target.workspace === this.requested.workspace) return;
    const native = this.host.current();
    if (!this.inFlight && !target.workspace && native === target.native) {
      this.finish(target);
      return;
    }
    // When disabling the replacement during a switch, keep the intermediate
    // All Tasks board covered until Google returns to its own Starred view.
    const reversing = target.native === 'starred' && this.waitForBoard;
    this.requested = target;
    this.waitForBoard = !!target.workspace && (wait || native !== 'all');
    this.host.highlight(id, this.waitForBoard || reversing);
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const current = this.host.current();
      if (current === target.native && (!this.waitForBoard || this.host.ready())) {
        this.finish(target);
        return;
      }
      this.cancel();
      if (current && current !== this.active?.native) this.finish({ native: current, workspace: null });
      else this.host.highlight(this.selected, false);
      this.host.failed(target.native);
    }, SWITCH_TIMEOUT_MS);
    this.sync();
  }

  private finish(target: TabTarget): void {
    const previous = this.customTab;
    this.cancel();
    this.active = target;
    const id = target.workspace ?? target.native;
    this.host.highlight(id, false);
    if (previous !== this.customTab) this.host.show(this.customTab);
    if (this.startup === 'last' && this.visible(id)) this.host.remember(id);
  }

  private cancel(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.inFlight = this.requested = null;
    this.waitForBoard = false;
  }

  private firstVisible(): TabId {
    return this.tabs.find(tab => tab.visible)!.id;
  }

  private visible(id: TabId): boolean {
    return this.tabs.some(tab => tab.id === id && tab.visible);
  }
}
