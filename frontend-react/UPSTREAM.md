# Frontend provenance

This frontend uses [satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin),
MIT licensed, at commit `e16c87f213a5ba5e45964e9b67c792105ec74d26` (version 2.2.1).
The original license is retained in LICENSE. The sidebar, Radix/shadcn primitives,
theme tokens, utility helper and mobile hook come from that project. Demo screens,
Clerk authentication, example users, charts and mock business data are omitted.

Sub2Video uses React, TypeScript, Vite, Tailwind CSS 4, TanStack Router and Query.
All business screens use the existing authenticated Gin APIs. The previous Vue
source in ../frontend remains intact to preserve ongoing collaborator work.

The existing Source Han Sans SC reading-font subsets are reused from the old
frontend. Their upstream SIL OFL is included as `public/fonts/OFL-SourceHanSans.txt`.
