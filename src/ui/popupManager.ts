export interface FloatingPopupController {
  close: () => void;
  syncTheme: (isDark: boolean) => void;
}

const controllers = new Set<FloatingPopupController>();

export function registerFloatingPopup(controller: FloatingPopupController): void {
  controllers.add(controller);
}

export function closeOtherFloatingPopups(except?: FloatingPopupController): void {
  for (const controller of controllers) {
    if (controller !== except) {
      controller.close();
    }
  }
}

export function closeAllFloatingPopups(): void {
  for (const controller of controllers) {
    controller.close();
  }
}

export function syncAllFloatingPopupThemes(isDark: boolean): void {
  for (const controller of controllers) {
    controller.syncTheme(isDark);
  }
}
