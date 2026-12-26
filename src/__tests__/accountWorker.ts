import { vi } from 'vitest';
import type { AccountBinding, AccountRequest } from '../shared/account';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

export const A = '100000000000000000001';
export const B = '100000000000000000002';
const email = (id: string) => id === A ? 'a@example.com' : 'b@example.com';

function storage() {
  const values: Record<string, unknown> = {};
  return {
    values,
    get: async (keys: string | string[] | null) => structuredClone(keys ? Object.fromEntries(
      [keys].flat().filter(key => key in values).map(key => [key, values[key]]),
    ) : values),
    remove: async (key: string) => { delete values[key]; },
    set: async (items: Record<string, unknown>) => { Object.assign(values, structuredClone(items)); },
  };
}

export const frame = (id: number) => ({
  id: 'extension', url: 'https://tasks.google.com/tasks/', tab: { id }, frameId: 0, documentId: 'document-' + id,
});

export async function accountWorker(fetchTasks: typeof fetch) {
  type Reply = (response: BackgroundResponse) => void;
  type Listener = (message: AccountRequest, sender: object, reply: Reply) => boolean;
  let receive!: Listener;
  let signIn!: (account: { id: string }, value: boolean) => void;
  const local = storage();
  const session = storage();
  const broadcast = vi.fn(async (..._args: unknown[]) => {});
  const event = { addListener: vi.fn() };
  const getAuthToken = vi.fn(async ({ account }: { account?: { id: string } }) => ({ token: account?.id ?? A }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url !== 'https://openidconnect.googleapis.com/v1/userinfo') return fetchTasks(url, init);
    const sub = new Headers(init?.headers).get('Authorization')?.slice(7) ?? '';
    return Promise.resolve(Response.json({ sub, email: email(sub), email_verified: true }));
  });
  const runtime = {
    id: 'extension', getManifest: () => ({ oauth2: { client_id: 'configured' } }),
    getURL: (file: string) => 'chrome-extension://extension/' + file,
    onMessage: { addListener: (listener: Listener) => { receive = listener; } },
    onStartup: event, onInstalled: event,
    sendMessage: vi.fn(),
  };
  vi.stubGlobal('chrome', {
    runtime,
    storage: { local, session },
    identity: { getAuthToken, onSignInChanged: { addListener: (listener: typeof signIn) => { signIn = listener; } } },
    permissions: { contains: async () => false, onRemoved: event },
    tabs: { sendMessage: broadcast, onRemoved: event },
    alarms: { get: async () => ({}), onAlarm: event },
  });
  await import('../background/service-worker');
  const route = (sender: object, message: AccountRequest) => new Promise<BackgroundResponse>(resolve => {
    receive(structuredClone(message), sender, resolve);
  });
  async function connect(tab: number, id = A) {
    const sender = frame(tab);
    const sessionId = crypto.randomUUID();
    const result = await route(sender, { type: 'BIND_ACCOUNT', sessionId, email: email(id), gaia: id, interactive: false });
    if (!result.ok) throw new Error(result.error);
    const binding = result.data as AccountBinding;
    const send = (request: BackgroundRequest | { type: 'UNBIND_ACCOUNT' }) => route(sender, { ...request, ...binding });
    return { binding, send, sender };
  }
  return { connect, route, broadcast, getAuthToken, local, session, signIn, runtime };
}
