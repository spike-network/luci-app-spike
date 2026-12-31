import { execFileSync } from 'node:child_process';

export const root = new URL('../', import.meta.url);
export const resources = new URL('luci-app-spike/htdocs/luci-static/resources/', root);
export const translations = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, runpy
m = runpy.run_path('scripts/i18n.py')
entries = m['catalog'](m['PO'].read_text())
print(json.dumps({('\\1'.join(k) if isinstance(k, tuple) else k): v for k, v in entries.items()}))
`], { cwd: root, encoding: 'utf8' }));

export function translate(text, context) {
  const key = (context ? context + '\x01' : '') + text;
  return Object.hasOwn(translations, key) ? translations[key] : text;
}

String.prototype.format ??= function (...args) {
  let index = 0;
  return this.replace(/%[sd]/g, () => String(args[index++]));
};
