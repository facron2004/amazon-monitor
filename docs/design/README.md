# Operations Workspace Design Reference

## v4 direction (current)

The console was rebuilt on 2026-11-21 around a single Apple-style design
system with a Pro density target.

- `apps/web/src/styles/tokens.css` is the only place that declares a custom
  property. It holds the Apple palette, the density scale, the four-step
  radius scale, the type scale and the legacy token aliases.
- `apps/web/src/styles/apple-theme.css` is the skin layer and loads last.
  It re-skins the shell, ships the shared `.ap-*` density primitives and
  retunes Element Plus.
- Density budget: 28px table rows (44px when a thumbnail is present), 6px/10px
  cell padding, 12px/14px panel padding, 14px/16px page padding, 26px buttons,
  28px inputs, a single 44px top bar.

Six views were restructured to the new information flow: 总览, 类目情报,
关键词, 竞品池, 运营行动中心, 任务. The remaining views inherit the palette
and density from the tokens without a layout rewrite.

The 行动中心 and 任务 views are now covered as well; see
`docs/CURRENT_STATE.md` for the shipped state.

## Principles

- Keep global context compact so operational data owns the viewport.
- Present summary, priority, action, and evidence in that order.
- Use neutral surfaces with system blue for commands and semantic colors only for status.
- Keep cards hairline-separated, avoid decorative page sections and elevation.
- Preserve dense tables, visible freshness, and responsive navigation.

## References

- `operations-command-center-apple-v3.png` - the previous (v3) direction, kept
  for comparison.
- `operations-workspace-apple-direction.png`, `operations-ui-reference.png` -
  earlier references.
