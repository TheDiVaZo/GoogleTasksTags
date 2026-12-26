export function isTasksRoute(url: URL = new URL(window.location.href)): boolean {
  if (url.origin !== 'https://tasks.google.com') return false;
  const path = url.pathname.replace(/^\/u\/\d+(?=\/|$)/, '');
  return /^\/embed\/fullscreen(?:\/|$)/.test(path) || !/^\/embed(?:\/|$)/.test(path);
}
