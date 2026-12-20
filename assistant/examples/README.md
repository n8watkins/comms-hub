# Example receptionist

This folder is an example of a receptionist for a business, as opposed to a person.
Riverbend Plumbing is a made-up business: its services, prices and area are invented.

To use it as a pattern, copy this folder (for example to `assistant/local/`, which is gitignored), replace every business fact in `receptionist-instructions.md` with your own, and keep the rules sections.
Then sync the copy:

```sh
node --env-file=.env scripts/telnyx-assistant-sync.mjs --dir assistant/local --dry-run
node --env-file=.env scripts/telnyx-assistant-sync.mjs --dir assistant/local
```

The assistant is created under the name in `receptionist.json`, or updated if one with that name already exists.
A second business line then points at it with `scripts/line-set.mjs <line> --assistant-id <id>` (see "Lines" in `worker/README.md`).
