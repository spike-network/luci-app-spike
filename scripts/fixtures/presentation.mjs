import { readFileSync } from 'node:fs';

// Use production formatters in view tests; only transport and DOM are mocked.
export const presentation = new Function('baseclass', 'rpc', '_', readFileSync(
  new URL('../../luci-app-spike/htdocs/luci-static/resources/tools/spike.js', import.meta.url), 'utf8',
))({ extend: value => value }, { declare: () => () => Promise.resolve({}) }, value => value);
