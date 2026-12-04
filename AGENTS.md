# Sub2Video Engineering Rules

## Project Scope

Sub2Video is a creator-facing video generation product. It is not an API gateway.
Do not add client-facing API keys, provider accounts, channel management, proxy
management, subscriptions, plugins, or API quota pages.

Before changing UI, read `docs/ui/design-system.md`. That file is the single
source of truth for visual tokens, component ownership, responsive behavior, and
AI-assisted changes.

Visual chrome follows the current baseline linked from `docs/ui/design-system.md`.
Files under `docs/原型设计/` are historical references, not the current visual
contract. Menus, routes, and the works/assets model follow `docs/产品方案总览.md`.
Do not copy HTML-only sidebar names (创作台 / 作品集) into Vue.

Intentional recipe-level visual changes must update the relevant Playwright
snapshots in the same change after visual review. Do not update snapshots only
to hide drift.

## Frontend Stack

- Active application: `frontend-react/`, based on `satnaing/shadcn-admin`.
- React + TypeScript + Vite, TanStack Router and TanStack Query.
- Tailwind CSS 4, Radix/shadcn primitives, class-variance-authority.
- `clsx` + `tailwind-merge` through `src/lib/utils.ts`, Lucide React icons.
- Real business APIs use the existing Go/Gin backend. Mock data belongs only in tests.
- User navigation: 创作、任务、资产、回收站、钱包. Admin: 供应商、客户、任务.
- `frontend/` retains the old Vue source and existing collaborator changes.

## Layer Ownership

- `frontend-react/src/styles/theme.css`: design tokens only.
- `frontend-react/src/components/ui`: reusable visual components and variants.
- `frontend-react/src/components/layout`: shared application shell.
- `frontend-react/src/features`: domain behavior, business views, and feature-scoped CSS using theme tokens only.
- `frontend-react/src/lib` and `frontend-react/src/hooks`: API clients, auth/session coordination, pure domain helpers, and shared hooks.
- Legacy `frontend/` Vue code keeps its historical `entities / features / widgets / pages` split.
- Feature views may use layout utilities such as `grid`, `flex`, `gap`, and `max-w` and semantic theme tokens (`var(--*)`).
- Feature views must not hardcode raw colors, arbitrary spacing, or ad-hoc button recipes.
- Do not override shared component visuals with arbitrary `class` values.
- Add a public variant only when at least two business surfaces need it.

## Tailwind Rules

- Never use arbitrary visual values such as `bg-[#123456]` or `px-[13px]` in
  pages, features, widgets, or entities.
- Never use `!important` for application UI.
- Use `cn()` for class merging and class-variance-authority for stateful variants.
- Keep `@apply` limited to global reset and cross-component utilities such as
  focus rings. Do not use it for business components.

## Validation

Every UI change must pass:

1. `pnpm lint:check`
2. `pnpm typecheck`
3. relevant unit tests
4. desktop and mobile browser inspection
5. visual regression tests when a shared component or layout changes

Do not update Playwright snapshots just to hide an unintended visual change.
Snapshot updates require an explicit reviewable change.

## Repository Safety

- On Windows, reuse `frontend-react/playwright.config.ts` for system Chrome tests.
  Standalone Chrome automation must also disable `AutofillAiWalletPrivatePasses`
  and `AutofillAmbientAutofill` in one merged `--disable-features` switch while
  preserving the installed Playwright defaults. Chrome's startup password probe
  can otherwise lock the local Windows account. When upgrading Playwright,
  synchronize the copied default list in that config and verify the launch args.

- Keep mock data deterministic.
- Do not add secrets, credentials, generated build output, or logs.
- Keep changes scoped to the Sub2Video project.
- Do not modify the existing `sub2api` worktree for this project.
