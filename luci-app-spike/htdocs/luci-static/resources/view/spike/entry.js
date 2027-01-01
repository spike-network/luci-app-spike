'use strict';
'require view';
'require ui';

// The dispatcher supplies the current revision even when this entry is cached.
// Keep it in effect until LuCI has loaded the view and all its dependencies.
return view.extend({
	__init__() {
		const action = L.env.nodespec.action;
		const original = L.env.resource_version;
		L.env.resource_version = (original || '') + '-spike-' + action.spike_revision;
		return ui.instantiateView(action.spike_view).finally(() => {
			L.env.resource_version = original;
		});
	}
});
