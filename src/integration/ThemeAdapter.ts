function parseRgb(color: string): [number, number, number] | null {
  const match = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isDarkRgb(rgb: [number, number, number]): boolean {
  const [r, g, b] = rgb;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.5;
}

/**
 * Synchronizes extension surface/text/accent tokens with the active Google Tasks
 * or Google Calendar light/dark theme.
 */
export class ThemeAdapter {
  private mediaQuery: MediaQueryList | null = null;
  private observer: MutationObserver | null = null;
  private targets = new Set<HTMLElement>();
  private listeners = new Set<(isDark: boolean) => void>();

  isDark(): boolean {
    return this.detectDarkTheme();
  }

  attach(target: HTMLElement): () => void {
    this.targets.add(target);
    this.applyToTarget(target);

    if (!this.observer) {
      this.startWatching();
    }

    return () => {
      this.targets.delete(target);
      if (this.targets.size === 0 && this.listeners.size === 0) {
        this.stopWatching();
      }
    };
  }

  subscribe(listener: (isDark: boolean) => void): () => void {
    this.listeners.add(listener);
    listener(this.detectDarkTheme());

    if (!this.observer) {
      this.startWatching();
    }

    return () => {
      this.listeners.delete(listener);
      if (this.targets.size === 0 && this.listeners.size === 0) {
        this.stopWatching();
      }
    };
  }

  syncAll(): void {
    const isDark = this.detectDarkTheme();
    for (const target of this.targets) {
      this.applyToTarget(target, isDark);
    }
    for (const listener of this.listeners) {
      listener(isDark);
    }
  }

  private detectDarkTheme(): boolean {
    const candidates: Array<Element | null> = [
      document.querySelector('main'),
      document.body,
      document.documentElement,
    ];

    for (const el of candidates) {
      if (!el) {
        continue;
      }
      const bg = window.getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
        const rgb = parseRgb(bg);
        if (rgb) {
          return isDarkRgb(rgb);
        }
      }
    }

    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  private readHostVar(names: string[]): string | null {
    const rootStyles = window.getComputedStyle(document.documentElement);
    const bodyStyles = document.body ? window.getComputedStyle(document.body) : null;

    for (const name of names) {
      const fromBody = bodyStyles?.getPropertyValue(name).trim();
      if (fromBody) {
        return fromBody;
      }
      const fromRoot = rootStyles.getPropertyValue(name).trim();
      if (fromRoot) {
        return fromRoot;
      }
    }
    return null;
  }

  private applyToTarget(target: HTMLElement, isDark = this.detectDarkTheme()): void {
    target.classList.toggle('gtt-theme-dark', isDark);
    target.classList.toggle('gtt-theme-light', !isDark);

    // Native Google Tasks uses --tasks-surface-container-low for the outer board backdrop
    // (#f8fafd light / #1b1b1b dark) and --tasks-list-background for the column cards
    // (#ffffff light / #131314 dark).
    const surfaceBg = this.readHostVar([
      '--tasks-surface-container-low',
      '--gm3-sys-color-surface-container-low',
    ]);
    const cardBg = this.readHostVar([
      '--tasks-list-background',
      '--gm3-sys-color-surface',
      '--gm3-sys-color-background',
    ]);
    const columnBorder = this.readHostVar(['--multilist-el-list-layout-border-color']);
    const rowHoverBg = this.readHostVar([
      '--tasks-editing-task-background',
      '--gm3-sys-color-surface-container',
    ]);
    const textPrimary = this.readHostVar(['--gm3-sys-color-on-surface']);
    const textSecondary = this.readHostVar(['--gm3-sys-color-on-surface-variant']);
    const accent = this.readHostVar(['--gm3-sys-color-primary']);
    const activePillBg = this.readHostVar(['--gm3-sys-color-secondary-container']);
    const activePillText = this.readHostVar(['--gm3-sys-color-on-secondary-container']);
    const border = this.readHostVar(['--gm3-sys-color-outline-variant']);

    const setOrClear = (prop: string, value: string | null) => {
      if (value) {
        target.style.setProperty(prop, value);
      } else {
        target.style.removeProperty(prop);
      }
    };

    setOrClear('--gtt-bg', surfaceBg);
    setOrClear('--gtt-card-bg', cardBg);
    setOrClear('--gtt-column-border', columnBorder);
    setOrClear('--gtt-row-hover-bg', rowHoverBg);
    setOrClear('--gtt-text', textPrimary);
    setOrClear('--gtt-text-muted', textSecondary);
    setOrClear('--gtt-accent', accent);
    setOrClear('--gtt-nav-active-bg', activePillBg);
    setOrClear('--gtt-nav-active-text', activePillText);
    setOrClear('--gtt-border', border);
  }

  private startWatching(): void {
    this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    this.mediaQuery.addEventListener('change', this.handleThemeChange);

    this.observer = new MutationObserver(this.handleThemeChange);
    this.observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    if (document.body) {
      this.observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      });
    }
  }

  private stopWatching(): void {
    this.mediaQuery?.removeEventListener('change', this.handleThemeChange);
    this.mediaQuery = null;
    this.observer?.disconnect();
    this.observer = null;
  }

  private readonly handleThemeChange = (): void => {
    this.syncAll();
  };
}
