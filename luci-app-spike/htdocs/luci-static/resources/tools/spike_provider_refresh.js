'use strict';
'require baseclass';

// Core answers unknown IDs (for example after a restart) with {ok:false},
// and a restarted Core may reuse an ID under a new task namespace.
function taskSnapshot(task, namespace) {
	if (!task || task.ok === false || !Number.isSafeInteger(task.id) || task.id <= 0)
		return null;
	if (namespace && task.task_namespace && task.task_namespace !== namespace)
		return null;
	return task;
}

function taskObservation(task, ref) {
	if (task?.code === 'provider_refresh_task_not_found' || task?.http_status === 404)
		return { issue: 'missing' };
	if (!task || task.ok === false || task.error && !task.id)
		return { issue: 'query' };
	if (ref.task_namespace && task.task_namespace && task.task_namespace !== ref.task_namespace)
		return { issue: 'changed' };
	if (task.id !== ref.id || (ref.task_namespace && !task.task_namespace) ||
		!['running', 'succeeded', 'failed'].includes(task.status))
		return { issue: 'query' };
	return { task };
}

function taskResult(task, providerId) {
	return (task?.provider_results || []).find((item) => item.provider_id === providerId) || null;
}

function taskProgress(task) {
	const results = task?.provider_id
		? (task.provider_results || []).filter((item) => item.provider_id === task.provider_id)
		: (task?.provider_results || []);
	return {
		completed: results.filter((item) => !['pending', 'running'].includes(item.status)).length,
		failed: results.filter((item) => item.status === 'failed').length,
		total: results.length
	};
}

function refreshState(provider) {
	return ['idle', 'queued', 'downloading', 'activating'].includes(provider?.refresh_state)
		? provider.refresh_state : provider?.refreshing || provider?.status === 'refreshing' ? 'downloading' : 'idle';
}

function observeActivations(previous, providers, now) {
	const next = new Map();
	now = now == null ? Date.now() : now;
	for (const provider of providers) {
		const candidate = previous.get(provider.id);
		const old = candidate?.source === provider.source ? candidate : null;
		const state = refreshState(provider);
		const activation = provider.last_successful_activation_unix_ms ?? provider.last_updated_unix;
		const updatedUntil = old && old.state !== 'idle' && state === 'idle' && !provider.last_refresh_error && activation != null && activation > (old.activation ?? -Infinity)
			? now + 3000 : old?.updatedUntil || 0;
		next.set(provider.id, { state, activation, updatedUntil, source: provider.source });
	}
	return next;
}

function displayStatus(provider, observation, now) {
	const state = refreshState(provider);
	if (state === 'queued') return 'queued';
	if (state !== 'idle') return 'refreshing';
	if (provider.last_refresh_error) return 'update_failed';
	return observation?.updatedUntil > (now == null ? Date.now() : now) ? 'refresh_succeeded' : 'idle';
}

function refreshError(provider) {
	return String(provider.last_refresh_error || '');
}

function summarizeError(error, maximumLength) {
	const limit = maximumLength || 72;
	const message = String(error || 'Provider refresh failed').replace(/\s+/g, ' ').trim();
	const http = message.match(/\bHTTP\s+\d{3}\b[^;]*/i);
	if (http) return truncate(http[0], limit);
	const timeout = message.match(/timed out after\s+([^:;,]+)/i);
	if (timeout) return `Download timed out (${timeout[1].trim()})`;
	if (/deadline has elapsed/i.test(message)) return 'Download timed out';
	const causes = message.split(/:\s+/).filter(Boolean);
	return truncate(causes[causes.length - 1] || message, limit);
}

function truncate(value, maximumLength) {
	const text = String(value);
	return text.length <= maximumLength
		? text
		: text.slice(0, Math.max(1, maximumLength - 1)).trimEnd() + '…';
}

return baseclass.extend({
	taskSnapshot,
	taskObservation,
	taskProgress,
	refreshState,
	observeActivations,
	displayStatus,
	refreshError,
	summarizeError
});
