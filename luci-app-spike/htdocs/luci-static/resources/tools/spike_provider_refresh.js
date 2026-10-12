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

function taskResult(task, providerId) {
	return (task?.provider_results || []).find((item) => item.provider_id === providerId) || null;
}

function taskProgress(task) {
	const results = task?.provider_id
		? (task.provider_results || []).filter((item) => item.provider_id === task.provider_id)
		: (task?.provider_results || []);
	return {
		completed: results.filter((item) => item.status !== 'pending').length,
		failed: results.filter((item) => item.status === 'failed').length,
		total: results.length
	};
}

function taskForProvider(tasks, providerId) {
	return (tasks || [])
		.slice()
		.sort((a, b) => Number(b.id) - Number(a.id))
		.find((task) => {
			if (task.provider_id && task.provider_id !== providerId)
				return false;
			const result = taskResult(task, providerId);
			return result && (result.status !== 'skipped' || task.status === 'running');
		}) || null;
}

function displayStatus(task, provider) {
	if (task?.provider_id && task.provider_id !== provider.id)
		task = null;
	const result = taskResult(task, provider.id);
	if (result && task.status !== 'succeeded') {
		if (result.status === 'failed') return 'update_failed';
		if (result.status === 'succeeded') return 'refresh_succeeded';
		if (result.status === 'pending' && task.status === 'running') return 'refreshing';
	}
	return provider.refreshing || provider.status === 'refreshing' ? 'refreshing' : 'idle';
}

function refreshError(task, providerId) {
	if (task?.provider_id && task.provider_id !== providerId)
		return '';
	const result = taskResult(task, providerId);
	return result?.status === 'failed' ? String(result.error || 'Provider refresh failed') : '';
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
	taskProgress,
	taskForProvider,
	displayStatus,
	refreshError,
	summarizeError
});
