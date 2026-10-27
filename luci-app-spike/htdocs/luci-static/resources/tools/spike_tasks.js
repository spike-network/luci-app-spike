'use strict';
'require baseclass';

const PROVIDER_REFRESH_IDS = 'spike.luci.provider-refresh-task-ids';
const MAX_PROVIDER_TASKS = 20;

/* Task IDs restart with Core, so each reference keeps the namespace that
 * issued it. Bare numeric IDs from older versions load with no namespace. */
function providerRefreshRef(entry) {
	const id = typeof entry === 'number' ? entry : entry?.id;
	if (!Number.isSafeInteger(id) || id <= 0)
		return null;
	const namespace = typeof entry?.task_namespace === 'string' ? entry.task_namespace : '';
	return { id, task_namespace: namespace };
}

function normalizeProviderRefreshTasks(entries) {
	const byId = new Map();
	(Array.isArray(entries) ? entries : []).forEach((entry) => {
		const ref = providerRefreshRef(entry);
		if (!ref)
			return;
		byId.delete(ref.id);
		byId.set(ref.id, ref);
	});
	return Array.from(byId.values()).slice(-MAX_PROVIDER_TASKS);
}

function providerRefreshTasks() {
	try {
		return normalizeProviderRefreshTasks(
			JSON.parse(window.localStorage.getItem(PROVIDER_REFRESH_IDS) || '[]')
		);
	}
	catch (err) {
		return [];
	}
}

function persistProviderRefreshTasks(entries) {
	const normalized = normalizeProviderRefreshTasks(entries);
	try {
		window.localStorage.setItem(PROVIDER_REFRESH_IDS, JSON.stringify(normalized));
	}
	catch (err) {
		/* Core still owns the task; only cross-page recovery is unavailable. */
	}
	return normalized;
}

return baseclass.extend({
	providerRefreshTasks,
	persistProviderRefreshTasks,
	rememberProviderRefresh: function (task) {
		return persistProviderRefreshTasks([ ...providerRefreshTasks(), task ]);
	},
	forgetProviderRefresh: function (id) {
		return persistProviderRefreshTasks(providerRefreshTasks().filter((ref) => ref.id !== id));
	}
});
