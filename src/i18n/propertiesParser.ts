export type TranslationParams = Record<string, string | number>;

function unescapePropertiesString(raw: string): string {
  let result = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\' || i + 1 >= raw.length) {
      result += ch ?? '';
      continue;
    }

    const next = raw[i + 1];
    switch (next) {
      case 'n':
        result += '\n';
        i += 1;
        break;
      case 'r':
        result += '\r';
        i += 1;
        break;
      case 't':
        result += '\t';
        i += 1;
        break;
      case 'f':
        result += '\f';
        i += 1;
        break;
      case 'u': {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          result += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        } else {
          result += 'u';
          i += 1;
        }
        break;
      }
      default:
        result += next ?? '';
        i += 1;
        break;
    }
  }
  return result;
}

function hasTrailingLineContinuation(line: string): boolean {
  let backslashCount = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    backslashCount += 1;
  }
  return backslashCount % 2 === 1;
}

/**
 * Parses a Java-style `.properties` text file into a key-value dictionary.
 * Supports `#` and `!` comments, `=` and `:` separators, multiline `\` continuations,
 * and standard escape sequences (`\n`, `\t`, `\\`, `\uXXXX`).
 */
export function parseProperties(source: string): Record<string, string> {
  const cleaned = source.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r\n|\n|\r/);
  const result: Record<string, string> = {};

  let i = 0;
  while (i < rawLines.length) {
    let line = rawLines[i] ?? '';
    i += 1;

    const trimmedStart = line.trimStart();
    if (!trimmedStart || trimmedStart.startsWith('#') || trimmedStart.startsWith('!')) {
      continue;
    }

    let logicalLine = trimmedStart;
    while (hasTrailingLineContinuation(logicalLine) && i < rawLines.length) {
      const nextLine = (rawLines[i] ?? '').trimStart();
      logicalLine = `${logicalLine.slice(0, -1)}${nextLine}`;
      i += 1;
    }

    // Find the first unescaped separator (`=`, `:`, or whitespace)
    let sepIndex = -1;
    let escaped = false;
    for (let idx = 0; idx < logicalLine.length; idx += 1) {
      const ch = logicalLine[idx];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '=' || ch === ':' || ch === ' ' || ch === '\t') {
        sepIndex = idx;
        break;
      }
    }

    let rawKey: string;
    let rawValue: string;

    if (sepIndex === -1) {
      rawKey = logicalLine;
      rawValue = '';
    } else {
      rawKey = logicalLine.slice(0, sepIndex);
      let valStart = sepIndex;

      // Skip whitespace before an explicit `=` or `:`
      while (valStart < logicalLine.length && (logicalLine[valStart] === ' ' || logicalLine[valStart] === '\t')) {
        valStart += 1;
      }
      if (valStart < logicalLine.length && (logicalLine[valStart] === '=' || logicalLine[valStart] === ':')) {
        valStart += 1;
      }
      // Skip whitespace immediately after separator
      while (valStart < logicalLine.length && (logicalLine[valStart] === ' ' || logicalLine[valStart] === '\t')) {
        valStart += 1;
      }

      rawValue = logicalLine.slice(valStart);
    }

    const key = unescapePropertiesString(rawKey.trim());
    if (!key) {
      continue;
    }
    result[key] = unescapePropertiesString(rawValue);
  }

  return result;
}

/**
 * Replaces `{name}` placeholders in a localized string with values from `params`.
 */
export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      return String(params[key]);
    }
    return match;
  });
}
