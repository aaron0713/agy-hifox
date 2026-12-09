When the user mentions `@[plugin:agy-hifox]` or `@HiFox Tasks`:

- If the user already names a task identifier (e.g. `PROJ-123`), call `get_hifox_task_detail` on `agy-hifox_viewer` directly to load the full task card into conversation context.
- Otherwise, call `list_hifox_tasks` on `agy-hifox_viewer` (defaulting to `待开始` and `进行中`, `assignedOnly: true`), let the user select one task via `ask_question` (`is_multi_select: false`), and then call `get_hifox_task_detail` to load that task card into conversation context so work or fix comments can continue in chat.
- If `list_hifox_tasks` or `get_hifox_task_detail` reports `WORKSPACE_REQUIRED`, ask the user for their HiFox workspace name (offering `availableOrganizations` slugs from the error payload if present, or asking them to enter it), then retry with `organizationSlug` (which saves it automatically).
- If `list_hifox_tasks` reports unauthenticated (`AUTH_REQUIRED`), tell the user to sign in inside the **HiFox Tasks** panel first (only call `open_hifox_tasks` if they want to open the sign-in view).
- Only call `open_hifox_tasks` when the user explicitly asks to open or preview the HiFox web page or board.
