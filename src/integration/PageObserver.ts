export function isTasksRoute(url: URL = new URL(window.location.href)): boolean {
  if (url.hostname === 'tasks.google.com') {
    return !url.pathname.startsWith('/embed');
  }
  if (url.hostname === 'calendar.google.com') {
    return /\/calendar\/(?:u\/\d+\/)?r\/tasks(?:\/|$|\?)/.test(url.pathname);
  }
  return false;
}

/**
 * Detects SPA route transitions between Google Calendar and Google Tasks without full page reload.
 */
export class PageObserver {
  private lastActive = false;
  private intervalId: number | null = null;
  private started = false;

  constructor(private readonly onRouteActiveChange: (isActive: boolean) => void) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.checkRoute(true);

    window.addEventListener('popstate', this.handleLocationChange);
    window.addEventListener('hashchange', this.handleLocationChange);

    // Lightweight fallback poll for History.pushState changes triggered inside Google's page world
    // (content scripts run in an isolated world and cannot directly wrap page-world history.pushState).
    this.intervalId = window.setInterval(() => {
      this.checkRoute(false);
    }, 600);
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    window.removeEventListener('popstate', this.handleLocationChange);
    window.removeEventListener('hashchange', this.handleLocationChange);
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private readonly handleLocationChange = (): void => {
    this.checkRoute(false);
  };

  private checkRoute(forceEmit: boolean): void {
    const active = isTasksRoute();
    if (forceEmit || active !== this.lastActive) {
      this.lastActive = active;
      this.onRouteActiveChange(active);
    }
  }
}
