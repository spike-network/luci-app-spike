#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

rpc = (ROOT / "luci-app-spike/root/usr/share/rpcd/ucode/luci.spike").read_text()
tools = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike.js").read_text()
view = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/profile.js").read_text()
updater = (ROOT / "spike/files/scripts/update-subscription.sh").read_text()
apply = (ROOT / "spike/files/spike-apply").read_text()

for method in ("subscriptions", "subscription_diff", "subscription_rollback"):
    assert method in rpc
assert "subscriptionDiff" in tools and "subscriptionRollback" in tools
assert "rollback_available" in view and "subscriptionStatus" in view
assert "If-None-Match" in updater and "If-Modified-Since" in updater
assert "subscription-userinfo" in updater and "SPIKE_SUBSCRIPTION_STAGE" in updater
assert "active.subscription.previous.conf" in apply
assert "subscription-rollback" in apply
assert "url" not in rpc[rpc.index("function subscription_record"):rpc.index("function is_running")]

print("subscription contract tests passed")
