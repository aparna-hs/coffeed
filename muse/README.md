# Muse integration templates

These are public examples, not a live installation or a backup. The connector and hook use `coffeed.example.invalid`; the hook is **disabled**. The Worker build does not deploy this directory.

## Files

- [Connector instructions](custom-connectors/custom.coffeed/CONNECTOR.md) and [Python helper](custom-connectors/custom.coffeed/bin/coffeed.py) for the Muse credential runtime.
- [Automated bag skill](custom-skills/coffee-bag/SKILL.md) for queued originals, printed details and the optional shelf JPEG. Use the [portable bag skill](../skills/coffee-bag/SKILL.md) instead for manual trials.
- [Enrichment skill](custom-skills/coffee-enrichment/SKILL.md) for library queries, roaster research and grind suggestions. The hosted setup guide uses this same file.
- [Hook definition](hooks/definitions/coffeed-pending-labels.json) and [polling script](hooks/scripts/coffeed-pending-labels.sh) for the Muse hook runtime.

## Configure a private copy

1. In a private workspace, replace `coffeed.example.invalid` with your own Worker hostname in the connector, polling script and bag skill. Keep the HTTPS host and credential allow-list identical. Use Muse's secure credential field, not a household code.
2. Install the connector and both skills under `~/workspace/` in Muse. The enrichment skill belongs at `~/workspace/custom-skills/coffee-enrichment/SKILL.md`. Place the hook script under `~/hooks/scripts/`. Check delivery and locale settings before importing the disabled hook. If updating an existing installation, keep its credentials, permissions and schedule rather than creating another hook.
3. Test with synthetic data and stubbed requests. The polling script requires Bash, curl, jq and the hook runtime. Enable polling only with household approval. Public status discloses when work is due. Library reads and enrichment are separate opt-ins.

Keep future raw exports in the ignored `coffeed-export/` directory. Copy only reviewed code and instructions here. Do not copy credentials, household data, production URLs, enabled schedules, timestamps or hook state.
