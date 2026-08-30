'use strict';
'require baseclass';

const PROVIDER_REFRESH_IDS = 'spike.luci.provider-refresh-task-ids';
const MAX_PROVIDER_TASKS = 20;

function providerRefreshIds() {
	try {
		const ids = JSON.parse(window.localStorage.getItem(PROVIDER_REFRESH_IDS) || '[]');
		return Array.isArray(ids)
			? ids.filter((id) => Number.isSafeInteger(id) && id > 0).slice(-MAX_PROVIDER_TASKS)
			: [];
	}
	catch (err) {
		return [];
	}
}

function persistProviderRefreshIds(ids) {
	const normalized = Array.from(new Set(ids || []))
		.filter((id) => Number.isSafeInteger(id) && id > 0)
		.slice(-MAX_PROVIDER_TASKS);
	try {
		window.localStorage.setItem(PROVIDER_REFRESH_IDS, JSON.stringify(normalized));
	}
	catch (err) {
		/* Core still owns the task; only cross-page recovery is unavailable. */
	}
	return normalized;
}

return baseclass.extend({
	providerRefreshIds,
	persistProviderRefreshIds,
	rememberProviderRefresh: function (id) {
		return persistProviderRefreshIds([ ...providerRefreshIds(), id ]);
	}
});
