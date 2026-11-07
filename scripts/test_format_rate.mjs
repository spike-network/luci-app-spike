import assert from 'node:assert/strict';
import { presentation } from './fixtures/presentation.mjs';

for (const [value, expected] of [
	[0, '0 KB/s'], [undefined, '0 KB/s'], [-1, '0 KB/s'],
	[512, '0.5 KB/s'], [17 * 1024, '17 KB/s'], [86 * 1024 + 205, '86.2 KB/s'],
	[1.5 * 1024 ** 2, '1.5 MB/s'], [375 * 1024 ** 2, '375 MB/s'],
	[999.6 * 1024, '1 MB/s'], [1023 * 1024, '1 MB/s'],
])
	assert.equal(presentation.formatRate(value), expected);
console.log('ok  rate formatting');
