const DRIVE = 'https://www.googleapis.com';
const FILE_NAME = 'tasktags-settings-v1.json';

export class DriveError extends Error {
  constructor(readonly status: number, message = 'Google Drive request failed') {
    super(message);
    this.name = 'DriveError';
  }
}

function invalidResponse(): never {
  throw new DriveError(200, 'Invalid Google Drive response');
}

function fileId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) invalidResponse();
  return value;
}

/** A token belongs to one Google account for the entire synchronization pass. */
export class GoogleDriveSettingsStorage {
  constructor(private readonly token: string) {}

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(DRIVE + path, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(15_000),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      });
    } catch {
      throw new DriveError(0);
    }
    if (!response.ok) throw new DriveError(response.status);
    if (init.method === 'DELETE') return;
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) invalidResponse();
      throw new DriveError(0);
    }
  }

  async accountId(): Promise<string> {
    const about = await this.request('/drive/v3/about?fields=user(permissionId)') as { user?: { permissionId?: unknown } };
    const id = about?.user?.permissionId;
    if (typeof id !== 'string' || !id.trim()) invalidResponse();
    return id;
  }

  async list(): Promise<string[]> {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      q: `name = '${FILE_NAME}' and trashed = false`,
      fields: 'nextPageToken,incompleteSearch,files(id)',
    });
    const ids = new Set<string>();
    const seen = new Set<string>();
    while (true) {
      const page = await this.request(`/drive/v3/files?${params}`) as {
        files?: { id?: unknown }[];
        nextPageToken?: unknown;
        incompleteSearch?: boolean;
      };
      // Only a complete, well-formed listing can establish that Drive is empty.
      if (!Array.isArray(page?.files) || (page.incompleteSearch !== undefined && page.incompleteSearch !== false)) {
        invalidResponse();
      }
      for (const file of page.files) ids.add(fileId(file?.id));
      const next = page.nextPageToken;
      if (next === undefined) return [...ids];
      if (typeof next !== 'string' || !next || seen.has(next)) invalidResponse();
      seen.add(next);
      params.set('pageToken', next);
    }
  }

  async read(id: string): Promise<unknown> {
    return this.request(`/drive/v3/files/${fileId(id)}?alt=media`);
  }

  async create(document: unknown): Promise<string> {
    const boundary = crypto.randomUUID();
    const metadata = { name: FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' };
    const json = JSON.stringify(document);
    if (json === undefined) throw new TypeError('Expected JSON settings');
    const part = (data: string) => `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${data}\r\n`;
    const file = await this.request('/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: part(JSON.stringify(metadata)) + part(json) + `--${boundary}--\r\n`,
    }) as { id?: unknown };
    return fileId(file?.id);
  }

  async remove(id: string): Promise<void> {
    await this.request(`/drive/v3/files/${fileId(id)}`, { method: 'DELETE' });
  }
}
