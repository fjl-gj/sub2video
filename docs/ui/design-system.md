# Sub2Video Design System

This is the source of truth for Sub2Video visual decisions. Read it before changing UI.

## Active baseline: light minimal creator tool (2026-11-10)

The user requested a global redesign using
[satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin). The active
frontend is `frontend-react/`, using its actual React/Radix/shadcn components and
theme at commit `e16c87f213a5ba5e45964e9b67c792105ec74d26`. The MIT license and
provenance are retained. Previous sections below describe the historical Vue
baseline and do not override this revision.

- The user rejected the first generic dashboard redesign and selected **浅色极简创作工具**.
  Use a near-white canvas, white content surfaces, graphite text/actions, subtle
  borders and restrained shadows. The component refinement below adds a faint
  lilac secondary tone and original illustration colors. Real media supplies the visual focus; no demo
  charts, decorative metrics or invented customer media. Dark mode remains optional.
- Invitation beta uses existing surfaces: administrator **客户 → 邀请管理** and
  creator **钱包 → 邀请好友**. Do not add invitation sidebar routes. The dialog
  keeps its heading/footer visible with one scrollable body, including short
  phones. Registration accepts a shared `#invite=...` fragment or manual code;
  public settings decide whether the field is required. The registration master
  switch remains independent. Show raw codes only in the successful creation
  view, with copy/manual selection and a reminder before leaving it. Lists use
  masked codes; personal usage records show masked email. An uncertain creation
  result requires a successful list refresh before another create attempt.
- Desktop: 240px sidebar, 64px collapsed rail with centered 40px controls,
  44px expanded navigation rows and a 56px header. Persist desktop collapse in
  localStorage. The header has left breadcrumbs and a right account menu; do
  not add a nonfunctional notification control. Workspace uses one 100dvh
  shell and one internal content scroll owner; the header never joins document
  scrolling. Main content has a shared 1440px maximum axis, centered on wider
  screens, with 24px desktop and 16px phone side padding. Use a 12-column grid
  with 24px gutters when columns are needed. Tables scroll inside their own horizontal region.
  Phones retain the accessible sidebar sheet. Natural long content remains
  reachable; do not hide overflow to disguise a layout error.
  Shared native scroll regions use `scroll-surface`: a transparent track, an
  idle transparent thumb, and a thin thumb on hover or keyboard focus. Touch
  and forced-color environments retain native discoverability. Keep a stable
  workspace gutter so this visual change never shifts content. Overflow stays
  with its owner; do not add nested vertical regions to ordinary cards.
  Template rails retain arrows, keyboard navigation and touch scrolling without
  a permanent native horizontal track. Desktop templates show four compact cards
  across their own full-width row; the section heading uses one row when space allows.
- The user clarified that “人物” meant **任务**. Client navigation has only
  创作、任务、资产、回收站、钱包. Admin navigation has only 供应商、客户、任务.
  The authorized AI-Image extension adds a creation mode inside 创作, beside
  AI-Video. Its project canvas occupies the available workspace below the same
  56px header; it is the explicit exception to the ordinary 1440px reading axis.
  Pan and zoom move the canvas viewport, never grow the browser document.
  Keep media cards and a compact bottom composer; reveal object controls and
  generation parameters when needed. Phones use compact media controls and a
  bottom panel. Generated updates preserve node position and current viewport.
  Use the existing font, color and control recipes. Do not add AI-Story, audio
  configuration placeholders in this release. The authorized AI-Video role
  mapping below is a working project feature, not an AI-Story entry.
  Keep a visible 项目资产 action beside the project selector, opening a small
  current-project panel with explicit canvas/reference actions. Each image has
  persistent save/view-asset and download controls. Asset imports retain their real source project
  and require confirmation. Reference uploads and imports add generation references
  only; adding an image to the canvas is a separate explicit action. Keep the model
  selector accessible by its label, with its configured price;
  only priced size/quality combinations are selectable. Explain incompatible
  reference input beside the composer instead of leaving an unexplained disabled
  generate action. On phones, explicit composer/reference changes may reframe
  media into the resized stage; background task updates never reframe it.
  On short phones, bound the expanded composer to the viewport: keep its heading
  and generation actions visible, and scroll only its input/reference/parameter
  region when needed. Hide canvas floating tools while composing on these short
  screens and restore them when the composer collapses; do not let them overlap
  the input panel or clip the generation action behind the workspace.
  The expanded image composer omits the duplicate creation title and visible
  prompt label, while retaining its accessible label. Its top-right actions put
  the prompt expand button immediately before collapse, with matching control
  sizes. Inline editing has no separate input frame; the outer card uses a faint
  border. Only the expand action opens the buffered, vertically resizable prompt
  dialog. The video composer's default prompt header remains unchanged.
- Asset identity is project/file identity: repeated imports locate the existing
  canvas node; only the explicit 再放一份 action creates another instance. Keep
  the source project and source task when present. Preview saved media through
  its asset identity even when the source task is unavailable. The compact asset
  panel distinguishes 已存资产 from the current project's 生成记录, including
  unsaved image/video outputs. Do not render video assets as image placeholders.
  Browse saved image/video assets by their existing folder paths, with immediate
  subfolders and a breadcrumb back to the project root. Start at their common
  folder, or reveal the folder containing an explicitly highlighted asset.
  Keep scrolling on an outer viewport and natural-height cards in an inner grid;
  many files must never compress the thumbnails or hide filenames/actions.
  Thumbnails show the whole image with contain sizing and open a large preview.
  Preview/cancel only change local display state; add/locate, duplicate and
  use-as-reference remain separate explicit actions. These actions and placing
  generation records keep the project asset panel open for consecutive choices,
  preserving its current folder, scroll position or history page. Explicit close
  controls still collapse it. Preserve readable two-line
  filenames, image/video playback and focus on returning from the preview.
  Image-to-video creation keeps its original project and source node, waits for
  the canvas save chain before navigation, and returns to that canvas after
  successful submission. Provenance and versions are selected-object details;
  generating another version preserves the explicitly selected current output.
  Refresh shared asset/task lists after saves without replacing a dirty canvas.
- Assets expose a compact single-column 项目列表 with selection and contextual trash actions.
  Show up to a 208px project viewport; longer lists scroll within it using the
  shared `scroll-surface` treatment. One to three projects keep their natural
  height. Larger collections expose local project search and retain the same
  list height while filtering, so the asset toolbar stays in place. Project
  search never changes the selected project or filters its files. Initial or
  explicit project selection may reveal its row within this viewport; background
  data refreshes preserve manual list scrolling. Keep metadata and actions
  compact, and stack row metadata on phones without horizontal overflow.
  The default project cannot be removed. 回收站 is an independent client sidebar
  entry between 资产 and 钱包, shared by expanded/collapsed desktop navigation
  and the phone menu. Its route is /app/trash with its own active state and
  breadcrumb. Remove the duplicate asset-page entry and the trash page's
  asset-parent back action; it contains removed projects and tasks across the
  workspace. Completed/failed/cancelled task records can
  enter it after confirmation; active or uncertain tasks cannot. Projects with
  active task dependencies remain protected. Trash has type filters, restore,
  and a separate permanent-delete confirmation with an acknowledgement checkbox.
  Display fixed deletion deadlines. Retention defaults to 30 days, accepts 1–365
  days, and changes apply to future removals only. Explain deletion consequences
  briefly: no refund, financial records and separately saved assets are retained.
  On phones, the empty asset state uses its component's own interior spacing;
  do not add a second outer padding block below the project list and filters.
- The shared image asset picker browses existing project folders, with real
  subfolder entries and a breadcrumb back to the project root. Start at the
  longest common folder of eligible images to avoid an unnecessary wrapper level.
  Ordinary browsing shows immediate folders and direct files; image search
  covers the current folder and its descendants. Show each image's actual path
  and a readable two-line filename. Derive folder counts from eligible images,
  never infer content categories from filenames. Empty or incompatible-only
  folders are absent from this image-only view. Project changes reset directory
  and search state, and stale or failed results cannot be selected. Keep the
  dialog frame and its project/search/navigation/footer controls stable while
  only the asset body scrolls. AI-Image canvas imports retain their existing
  image formats; video/image reference inputs retain their stricter formats.
- Local upload pickers support multiple files. Project assets upload each file to
  the original project/directory in sequence, show batch progress, and retain
  successful files when others fail. Retry only the explicitly failed files;
  an unknown receipt requires checking the project before another upload. Do not
  navigate on every file or move a user who changed their project/search view.
  Canvas imports use one confirmation, a compact scrollable file grid and an
  independent non-overlapping node per image, within the 200-node capacity.
  Reference uploads remain separate from canvas imports: AI-Image accepts the
  configured reference capacity (currently four), AI-Video uses actual model
  options, and first/last frame replacement stays single-slot. Report omitted
  files instead of silently discarding them. Cancel before confirmation uploads
  nothing. A session/project change cannot apply late batch results elsewhere.
- In the video reference preview, the thumbnail rail's plus action only selects
  the next empty reference slot; it never launches a file picker or uploads.
  Keep separate, adjacent `从资产选择` and `从本地上传` actions for the current
  slot, both available for filling or replacing an image. The empty preview is
  a noninteractive slot placeholder. Asset selection temporarily replaces the
  preview; choosing or cancelling returns to the same selected slot so creators
  can continue adding images. Local selection keeps the existing single-slot
  replacement contract and stays in the draft until generation is confirmed;
  the composer's separate batch attachment input retains its multi-file contract.
- Video multi-image modes expose up to three reference audios according to the
  current model options. Show each file with its independent `<Audio 1>` through
  `<Audio 3>` label; subject and speaker IDs do not determine these file numbers.
  Support adding, replacing and removing files without uploading until final
  generation confirmation. Removal invalidates references to that file and
  adjusts later references with their original files. Check native `<Picture N>`
  and `<Audio N>` references as well as local mention syntax before estimating
  and submitting; missing or malformed inputs must not create a charge. Reference
  images and audios share the existing 50 MiB inline-media budget. Phone creation
  preferences use the shared centered dialog with a fixed heading and scrollable
  settings body, so adding files cannot push the panel outside the viewport.
  Turning generated audio off retains draft files and prompt text; turning it
  back on restores their use. Inactive files are excluded from outgoing requests.
  Missing/removed audio references offer explicit recovery beside the error:
  map to a current recording or convert a supported six-section voice definition
  to model-generated speech, preview the complete result, then apply. Preserve
  dialogue and image/subject/speaker identities; refuse ambiguous soundtrack or
  mixed-purpose conversion. Never revive a removed reference by its number alone.
  The recovery dialog keeps heading/actions fixed and one scrollable body on
  phones. A changed draft/source disables applying an old preview. Role previews
  must report removed audio references instead of presenting a false success.
- AI-Video multi-image creation exposes a compact 角色对应 action beside the H3
  prompt editor. Phones use its labelled people icon to preserve the existing
  composer height across mode changes. Its dialog has fixed heading/actions and
  one scroll owner, with role/material, first-speaker order and prompt-preview
  tabs. Project profiles save stable role identities, visual/voice descriptions
  and optional owned media sources with an independent server revision.
  Per-generation Subject/Picture/Audio/S ordinals remain independent. Creators
  explicitly assign subjects and first-vocal order for the whole target video;
  never infer identity from filenames or lock a character to S1 across videos.
  Multiple roles may share a picture and one role may use several pictures.
  Native generated voice descriptions do not require an audio file. Reference
  audios remain optional uploads and keep their existing independent order.
  Preview and cancellation do not upload or rewrite the draft. Saving project
  roles explicitly uploads selected local references; retain confirmed upload
  identities across refresh so later generation reuses them. Only confirmed
  preview application changes the prompt. Keep original dialogue and unrelated
  subjects; ambiguous definitions/speakers require manual correction. Changes
  to attachments or a previously confirmed prompt require fresh confirmation.
  Server conflicts and unknown saves require rereading, not automatic replay.
- Task delivery's save-to-assets dialog selects a project and an existing
  directory through breadcrumbs and folder entries. Project changes reset the
  directory; pending, failed and stale directory reads cannot be saved. The
  project root is a browsing location, not a file destination in the current
  asset model. Saving creates a directory record for the already persisted
  object; repeating a save returns the first saved location instead of moving
  or copying the video.
- Both portal account menus open 个人资料 within their own authenticated portal.
  Use the standard 640px single-column form: account ID, email and registration
  date are read-only; nickname is editable and synchronizes with the account menu.
  Errors retain the entered nickname and expose one accessible alert.
- Typography uses the reference's checked default **Geist**, self-hosted from
  the official distribution, with system sans-serif fallback for Chinese. No
  runtime font CDN. Font provenance and OFL are in public/fonts/geist-v1/.
  Previous Noto Sans SC and Source Han assets remain historical, without active
  declarations. Only six sizes are allowed: 12/14/16/20/24/30px. Body is 14px
  with 1.5 line height; tables are 14px with tabular-nums. Page titles are 20px,
  card titles 16px. Use weights 400 body, 500 emphasis, 600 titles; no 700.
  Inputs on phones stay 16px. Chinese headings use normal letter spacing.
- Spacing uses a 4px base: 4/8/12/16/24/32/48px. Cards use 16–24px interior
  padding. Single-column forms have a 640px maximum; two-column forms keep
  labels left aligned with paired controls aligned. Existing metric-card grids
  use 4/2/1 columns on desktop/tablet/phone; never invent metrics to fill a grid.
- Shared default buttons, inputs, selects and icon buttons are 40px on desktop,
  at least 44px below768px. Compact32 is for table/pagination/category actions;
  mobile controls still provide44px targets. Named lg and icon-lg are44px for
  paired creation CTAs, media playback and template navigation. Controls in one
  row share height and center alignment; use shared sizes, never per-page hacks.
  Labels use14/20. Dialogs stay within the visible viewport and allow contents
  to scroll; media/preference dialogs retain fixed headers and scrollable bodies.
  Light/dark use the same neutral graphite family, complete sidebar tokens and
  color-scheme so browser audio/scrollbars follow the selected theme.
- Use one H1 and relevant actions. Add a description only when it explains a
  choice or consequence; omit slogans and statements that repeat the controls. Creation uses one prompt
  centered composer inspired by the observed Xiaoyunque workspace: compact
  upload/reference tools and mode tabs, a model/output-preferences popover,
  and an explicit price/submit footer, three actual catalog modes, real parameters,
  explicit estimation and final confirmation. Upload only after confirmation.
  The video composer and templates share a 1280px maximum axis. Use 24px card
  padding, 16px before the toolbar and 48px between composer and templates (32px
  on phones). Template cards remain at most 288px wide. The prompt is a 128px
  desktop / 96px phone borderless inline editor: clicking, typing, spaces and line
  breaks stay in place. The upper-right expand button opens the wider buffered
  modal editor; its textarea can be resized vertically within the viewport.
  Keep the modal heading and actions fixed, with its input/reference body scrollable
  when needed. Cancel preserves the inline prompt and applying returns focus without scrolling.
  AI-Image uses the same prompt editor. Mode tabs precede the attachment tools so
  changing attachments does not move the tabs. The @ control references already
  attached pictures and inserts @图片N at the prompt cursor; it never opens an asset
  picker. With no pictures, keep this toolbar action available and show an explicit
  add-picture action. Do not insert a bare @ or duplicate the toolbar action inside
  the editor footer. Legacy standalone @ lines are empty triggers and are removed
  when restoring video drafts or applying an edit; normal text, email and real
  picture references remain intact. Removed references become invalid markers and block submission until fixed.
  Inline and expanded prompt editors highlight valid picture references with the
  same muted purple text/background tokens; missing and removed references use
  the destructive color and a wavy underline. Ordinary email addresses, names and
  bare @ characters retain normal text. Keep native textarea editing, selection,
  clipboard, IME and resizing; color markers never change glyph metrics. The
  decorative highlight layer is hidden from assistive technology and disabled
  in forced-color mode, which restores native text and selection colors.
  Multi-image video creation exposes a `六段规范` action beside prompt expansion,
  without changing the mode/material/output toolbar's geometry.
  Its H3 full-reference editor uses the fixed six sections: `subject_definitions`,
  `summary`, `retention_analysis`, `detailed_description`, `overall_soundscape`, and
  `non_diegetic_music`. Keep separate field labels, full-text import and a merged
  submission preview. Editing stays buffered until explicit application; cancel
  leaves the original draft untouched. Plain text, malformed imports and dialogue
  must never be silently discarded. Show the actual attached image/audio order and
  filenames. Mapping a global picture number to a current attachment requires a
  preview and confirmation; preserve subject, speaker and dialogue identities.
  Explain that H3 can generate sound without an uploaded reference audio file;
  `<Audio N>` denotes a real optional reference file, not a generated voice ID.
  Reuse the current draft/prompt and submission contract. The modal keeps its
  heading and actions fixed, with one scroll owner for its body on desktop and
  phones; importing, mapping and previewing never upload, estimate or generate.
  During IME composition, show the native input and restore highlighting after
  composition ends so pre-edit text and its native decoration remain visible.
  Templates occupy their own row below the composer; recent tasks are omitted here.
  Template category,
  navigation and card interactions must not move their boxes or scroll the
  surrounding workspace; return focus without scrolling when a preview closes.
- Route code remains split and preloadable. A pending page keeps the shared
  navigation/header mounted and confines its loading state to the content area.
  Same-portal internal links use client routing. Cross-portal document navigation
  remains intentional to preserve independent authentication contexts.
- Video model changes retain parameter values, control opacity, DOM and popover
  geometry while the new options load. Keep the last displayed settings for error
  recovery; a late response from another model must not become the displayed fallback.
  Parameter controls are temporarily read-only without fading the whole group.
  Quote and submit require the current model's successful options, never placeholder
  values; new legal defaults appear together when that response arrives.
  Apply the same rule to cold mode changes, including the currently displayed
  duration, resolution and aspect ratio when the new draft resets its raw values.
  Mode/model loading status uses the existing geometry and accessible busy state;
  never insert a temporary row into the composer. Give the preference summary a
  stable desktop width and the price row a stable line box so changed labels or
  invalidated estimates cannot wrap or resize the toolbar and footer.
  Base toolbar wrapping on the composer container, including its field padding:
  at 832px and below, preferences occupy a fixed separate row; at 576px and below,
  modes occupy their own row. Attachment tools retain a 44px row in every mode.
  Save dirty drafts before same-portal navigation and continue through the client
  router without reloading the document. Successful video submission uses the same
  router to open its task detail. Cross-portal navigation retains document isolation.
  Close the mobile menu from the successful deferred draft-navigation path, not
  global router events: background address synchronization must leave it open.
- Client tasks keep title, type, status and search controls fixed below the shell
  header. A named, focusable results region owns vertical scrolling, including
  pagination; the surrounding workspace does not add a second scrollbar. Cards use
  four columns from 1280px, two from 768px and one below 768px. New filters/pages
  reset result scroll only when the replacement arrives; background refresh preserves
  the current position. Same-selection refresh failures keep cached cards and show
  a retryable alert outside the scrolling results; only an initial load failure
  replaces the results. Cancel obsolete task queries on selection/navigation changes.
  Signed media URL renewal must preserve the loaded resource and player position
  while its current URL remains usable; actual resource changes, media errors and
  approaching expiry select the newest complete signed URL. Task detail gives the
  real player priority and a compact parameter sidebar.
  Task detail uses matching result and parameter cards, with equal desktop top
  and bottom edges. Keep type/status, the contained player, progress and actions
  inside the result card. Both cards share their heading/padding recipe; narrow
  screens stack them at natural heights. New structured H3 video prompts use a
  deterministic mode-and-duration task name rather than a raw field prefix.
  Existing detail titles only receive that display fallback when they match a
  known historical prompt truncation; preserve custom names and original data.
  Long task prompts show a six-line preview without an inner scrollbar. Only its
  explicit upper-right expand action opens a read-only prompt
  dialog; clicking the preview itself does not open it. Keep the dialog heading
  and close control fixed while its focusable text body owns vertical scrolling,
  preserving the full original text, line breaks and long tokens without horizontal
  overflow. Opening and closing preserves workspace scroll and returns focus to
  the expand action. Task changes close the previous prompt dialog; successful
  background status refreshes preserve its scroll. Apply this to image and video
  task details without changing task or prompt data.
  Assets preserve the project/directory model, with custom
  directory operations and project-wide search. Empty states are quiet and truthful.
  Status, page and search transitions retain the last task results until the
  replacement arrives. Keep count slots and filter borders mounted at the same
  size; unknown counts use an em dash, never invented zeroes. Mark the results
  busy and make retained, mismatched results inert. Errors remain explicit and
  retryable. Task status and template categories share the stable `filter`
  button variant; selection changes color without changing box dimensions.
- Administration keeps three navigation entries. Supplier details and platform
  configuration stay in context; customer and task actions replace content inside
  one dialog, without stacking dialogs and dark backdrops.
  Task detail shows selected execution identifiers, cost/refund facts and recent
  execution events instead of raw provider snapshots. Running tasks refresh every
  five seconds; pause polling while an operator fills in a recovery action.
  Manual refresh remains available. Recovery actions come from the server and
  require evidence, confirmation and the current recovery version; a conflict
  requires explicitly rereading the task before resubmission. Recovering an
  already refunded task clearly states that delivery will not recharge it.
  Mark active tasks requiring manual reconciliation as 待核对 in list/detail and
  provide the matching server filter; historical refunded failures keep their
  original status. Opening a recovery form freezes its task snapshot. Background
  reads cannot erase the draft; failed/conflicting reads retain it and block
  resubmission until an explicit successful reread.
  Customer ledger replaces customer detail within the same dialog and exposes
  balances and related task identifiers. Redeem-code management is a contextual
  entry on Customers: masked code list, status filter, paginated use history and
  confirmed revocation. Keep already credited balances and use history visible.
  Code issuance uses a server-owned receipt and revision for each administrator.
  Keep safe request metadata in browser storage before sending and coordinate
  tabs; bind delayed actions to the original login session. Closing, reloading
  or switching devices cannot silently bypass an unconfirmed issuance. Show
  the exact issuance receipt in the same dialog. Confirm saving after receiving
  the full code; when its receipt is unknown, reread that request and stop it
  before issuing again. A successful list refresh alone never releases a request.
  Only a successful server confirmation or stop releases the local guard. A
  stop also prevents a delayed original request from issuing later. Keep full
  codes only in the original successful result, never in persisted metadata.
  Suppliers expose 图片配置 directly; it opens the image tab of the same
  configuration dialog. Model rows have a visible 设置 menu for model/pricing
  and enablement. Suppliers also expose 工作流设置: choose automatic cost-based
  routing or an existing fixed execution per model/mode, with its actual workflow
  code, supplier and capabilities visible only in management. Use one dialog;
  its heading/close action remain fixed while the body scrolls on short phones.
  Failed saves retain the selection; version conflicts require explicit rereading
  before another save. Reload both policy and executions before replacing a draft.
  New AutoDL H3 multi-image executions offer named U08/U24/U30 templates, copy
  capability defaults only, remain disabled, and never invent procurement costs.
  Both task portals expose 全部 / AI-Image / AI-Video with
  matching server filters and type badges. Type and page change atomically;
  retained results stay inert until the replacement arrives.
  Customer pagination and search also retain the previous table and scroll
  position while loading. Keep retained rows inert, disable pagination, and show
  the returned data's page number until replacement. Loading cannot replace a
  multi-row table with one temporary row; failures stay explicit and retryable.
  All three record tables share the compact density (32px header, 8px cell
  padding), 16px page section gaps and pagination without duplicated top padding.
  Pagination uses the shared 32px `icon-sm` size (44px touch target on phones).
  Wide tables scroll horizontally inside a focusable, named table region.
  Dialog grids use an explicit `minmax(0, 1fr)` column so wide labels or tabs
  cannot expand an implicit track into the dialog's padding on small screens.
- Client login is `/auth/login`; management login is `/admin/login` and visibly
  says 管理端登录. Management deep links retain their destination through login.
  Client and management are separate entrances with no workspace-switch links.
  Each portal keeps its own browser session, logout and refresh coordination;
  signing into one must never sign into the other. Legacy shared browser tokens
  are not imported; both portals require a fresh login after this upgrade.
  Login and registration destinations stay inside their own portal. Legal,
  logo and missing-page links return to the same portal. Management does not
  expose the client's email-recovery entry. Cross-portal
  document navigation starts that portal's own auth context, never reusing the
  previous portal's provider or query cache.
  An ordinary account signed into management sees an explicit permission page
  and can sign in with a management account; never silently redirect it into
  creation. Backend accounts/passwords remain shared, with server-side admin
  checks intact; browser separation does not introduce a new account database.
- Login, registration and recovery use the existing brand film as a full-viewport
  desktop background and a solid foreground form card on the right. The lower-left
  still strip and visible playback controls are removed. No half-screen outer shell or
  decorative captions. Cover cropping must leave the subject readable; the logo
  stays outside the form card. Long registration content can scroll
  naturally. No invented customer work or fake playback controls on stills.
  Provenance stays in `public/brand/auth/ATTRIBUTION.md`.
  Screens below 1024px show only the form and do not mount the media. Reduced
  motion/data-saving show only the poster; hidden
  pages pause, media failures retain the poster and never block authentication.
- Historic task configuration requires explicit draft replacement, then a new
  estimate and final confirmation. Asset selection reuses owned asset IDs.
- Original editorial prompt templates may show clearly labelled composition
  diagrams. Applying a template requires confirmation and supplies no fabricated
  customer work or generated media. Reference templates still require owned images.
- Reference audit on 2026-11-11: observed Xiaoyunque's actual `/home` composer,
  preferences popover and `/asset` project/resource organization. Adopt the
  creator-focused hierarchy with existing shadcn components and current product
  capabilities; do not imply that its models or agents are available here.
- Public registration/recovery follow loaded runtime settings. Disabled email
  recovery must state that clearly. Never claim SMTP delivery from UI Mock tests.
  Reset-password forms validate the 72-byte UTF-8 password limit before sending.
  Temporary reset failures preserve the entered values and the link for retry;
  an expired, used or unversioned legacy link explicitly requires a new link.
- Tokens: `src/styles/theme.css`; primitives: `src/components/ui`; shared shell:
  `src/components`; domain behavior: `src/features`. Business recipes do not use
  `@apply`. Existing ownership, truthful states and accessibility rules still apply.
- Keep rotating-token/session fences. Persist exact pending creation requests
  and reserve them atomically across tabs. Lost/malformed responses never allow
  generating a new request ID for an unresolved request.
- HTTP origins such as 107 require atomic IndexedDB coordination when Web Locks
  is unavailable; single-tab refresh coordination alone is insufficient.
- Active task routes: `/app/tasks` and `/app/tasks/:id`. Redirect old works and
  overview links. Keep project/asset deep links. Removed menus do not delete data.
- Intentional snapshots live in `frontend-react/tests/snapshots/`, reviewed at
  1440px and390px. Mock contracts, real database validation, deployment and real
  supplier generation remain separate status facts.
  Chromium checks must remove the default headless `--hide-scrollbars` flag.
  Check real overflow, wheel/keyboard reachability, hover/focus chrome and
  screenshots together; screenshots with hidden native bars cannot establish
  the scrolling contract.


### Copy and hierarchy refinement (2026-11-11)

- Follow the user feedback: remove decorative microcopy, repeated subtitles and
  duplicate shortcuts. Keep field labels, real status, constraints, errors,
  replacement consent and financial consequences at the relevant action.
- Creation: one short centered desktop title (left aligned on phones), a compact white composer, a quiet
  action bar, then prompt templates on a separate row. Recent tasks stay in the task page.
  Template cards show illustration and title; details stay in their dialog.
  Cards form a horizontally scrollable strip within the template column, with
  a partial next card indicating more content on narrow screens. Desktop shows four cards.
- Page titles, including creation, use 20px/600; creation section
  titles 16px/600, primary reading 14px. Separate sections by 32-48px and
  keep controls closer within each group. Do not fill empty space with small text.
- Sidebar shows the brand without a tagline. Account email belongs in the
  account menu. Headers show one location label. Preserve keyboard labels,
  visible focus and 44px mobile targets when removing visible text.
- Wallet gives the balance visual priority, uses a quieter redemption region,
  and displays transactions without a second enclosing card.
  Keep the overview compact: amount and creation action share a row when space
  allows, with natural wrapping for larger balances. Use readable compact ledger
  rows so five ordinary records and pagination fit a 1280x720 desktop. Longer
  lists and narrow phones scroll in the existing workspace content area; do not
  add a second ledger scrollbar or hide overflow to force content into view.

### Component refinement after reference comparison (2026-11-11)

- Revisited the actual Xiaoyunque `/home` composer, preferences and `/asset`
  resource cards. Adapt its grouped capsule controls, integrated composer and
  framed media cards to the existing light shadcn workspace. Keep the short
  titles and current text; add no explanatory subtitles or promotional copy.
- Shared buttons use capsule corners; default icon controls are 40px on desktop
  and 44px on phones; template navigation uses the named 44px size. Secondary controls have a faint lilac surface. Inputs and
  selects use 16px corners; popovers/dialogs use 16px corners and shared elevation.
- Creation has a content-width composer on desktop, an integrated white
  action row, grouped mode controls and a separate preferences capsule. Mobile
  retains a left-aligned heading and the fixed-heading, scrolling-body popover.
- Template cards have white inset frames, original scene color tones, larger
  covers and quiet shadows. The rail has 44px scroll controls, keyboard reachability,
  boundary disabled states and enough padding for visible focus rings. Filtering
  resets the rail. Reduced-motion preferences use immediate scrolling.
- Task/recent/asset cards use inset media and clear cover/caption boundaries;
  directory icons have a light tonal base. Wallet uses separate graphite balance
  and white redemption cards. Selected navigation uses a graphite capsule.
- Colors and elevation live in `src/styles/theme.css`; original illustration
  tones use `--studio-lilac`, `--studio-rose`, `--studio-sky`, `--studio-mint` and
  the existing `--studio-highlight`. Components consume `--shadow-surface`,
  `--shadow-float` and `--shadow-control`; pages do not define new visual recipes.

### Compact image attachments (2026-11-11)

- First/last frames use two small paper-style thumbnails; multi-image reference
  uses a stack of at most three visible thumbnails and a count. Both sit inline
  with the + and @ toolbar buttons in a 44px control row, including on phones.
  Do not add a separate attachment row or restore the expanded upload grid.
  Mode and preference controls may wrap independently on narrow screens.
- Clicking a thumbnail opens one large-image preview dialog with thumbnail
  navigation, replacement, owned-asset selection and removal. Images use contain
  in the large preview. Escape returns focus to the compact trigger. Arrow
  navigation keeps focus inside the dialog when an end button becomes disabled.
- Close the preview before handing off to the owned-asset picker. Do not stack
  active dialogs. Closing the picker restores the compact or global reference
  trigger, including cancellation. Keep first/last slot identity and multi-image source order;
  missing slots do not become different references after filtering the display.
- Preview and navigation only change local display state. File selection remains
  local until explicit generation confirmation; reuse authenticated Blob previews
  for existing asset/upload sources. Editing in a portal obeys the same draft
  lock as the composer; opening or closing a preview never estimates or submits.
- Existing JPEG/PNG/WebP and 12MB checks remain. Successful replacement clears
  an obsolete field error, while a failed replacement retains the current image.


## Design revision for review (2026-10-08)

[UI design specification proposal](./ui-design-spec-2026-10-08.md) records the user's homepage/login feedback, verified typography issues, proposed type/control scales, layout diagrams and acceptance criteria. The homepage/authentication background and entrance-specific scales below have been implemented locally; broader product typography proposals remain for review. The user has explicitly clarified the full-background direction below; it supersedes the previous inset-media composition, with implementation and release evidence recorded separately. Adopt remaining confirmed details here alongside implementation and reviewed snapshots; do not maintain a competing design system.

### Full-background entrance (2026-10-08)

The homepage first screen and the entire login/register viewport use edge-to-edge video or a matching poster. Background media extends beneath navigation, text and forms, with zero outer margin, border or radius and no content max-width. Use proportional cover cropping without stretching. The 1760px maximum and safe gutters constrain foreground content and below-fold sections only; there must be no empty side bands, centered rounded media card or opaque full-height form-side panel. Desktop forms overlay the shared background; mobile retains a full-viewport poster/background with a single-column foreground form, not a short media header. Tall forms scroll naturally and remain usable with the keyboard open. Local dark scrims provide contrast without splitting the background. Actual delivered-video players continue to preserve the complete frame using contain. The current change implements this composition; local verification and 107 release evidence remain separate facts.

Entrance scales: desktop form 400px (420px at 1920px and above, 360px around 1024px), mobile within 16px safe gutters; form titles 28/38 desktop and 24/34 mobile, description 16/26, labels 14/20 at actual weight 500, input text 16/24 and 48px input height. Authentication primary buttons use the shared `xl` size (48px, 16/24, weight 500); the existing `lg` remains 44px for unaffected working surfaces. Shared input `lg` provides the larger fields without overriding component visuals in features. Password visibility and verification actions have 44px touch targets. Homepage scales follow the approved refinement below. Remaining general workspace scales below are unchanged.

### Approved homepage refinement (2026-10-09)

The user approved [the refined homepage prototype](./homepage-design-2026-10-09/refined/index.html), then further simplified it via [xyq-create-2026-10-13](./xyq-create-2026-10-13/), and again on 2026-10-16: full-viewport brand film with **no page scroll**; one right-aligned headline **一句话，一个镜头。** and primary **开始创作** raised into the film; header action is only **登录** (authenticated: 我的工作台); remove homepage nav, mode cards, and the homepage footer (including 服务条款 / 隐私政策). Login and registration ask for consent with a checkbox, **我已阅读并同意 服务条款 与 隐私政策**, without an underline. Those legal links are not repeated in the authentication header. Tutorials and help remain reachable through their own routes, not the homepage chrome. Use the existing palette, fonts and tokens, not a second design system.

Homepage title is two composed lines, **一句话，** and **一个镜头。**, right-aligned with the primary action. Scales: 72/76px desktop, 88/92px at 1920px and above, 56/60px below 1024px, 36/40px on phones, 28/32px at 320px, 360–389px or short mobile screens, 48/52px on short desktop heights. Letter-spacing is 0.04em. Primary creation action: 18/28px, minimum height 56px desktop and 52px mobile, pill radius. These entrance-specific scales do not alter workspace typography. The homepage never calculates prices or submits tasks; **开始创作** enters `/app/create`.

### Right-aligned public typography refinement (2026-10-09)

The user's follow-up keeps the two-line headline and primary **开始创作** action together on the right foreground axis. Keep the headline at 56/60px below 1024px, 36/40px on phones and 28/32px on narrow or short phones; other approved scales remain.

Public and workspace UI both use Source Han Sans SC via `--s2v-font-reading` (2026-10-16 unify). `--s2v-font-public-display` aliases the same stack so older references stay compatible. The Inter wordmark and JetBrains Mono money/ID faces remain exceptions. Self-hosted font files under `frontend/public/fonts/` stay available; the former WenKai-derived public display file is no longer required for live UI.

The homepage has no playback, pause or retry controls/captions. It plays muted video automatically after load/idle on eligible desktops, retains the poster on phones, reduced-motion/data-saving settings or playback failure, pauses offscreen/hidden, and resumes only while eligible. Genuine media failure must not trigger repeated requests. Login/registration keep their existing playback controls. Removing the homepage pause action is the user's explicit visual requirement; do not claim full conformance with continuous-animation pause-control accessibility criteria.

## Current baseline: commercial studio (2026-09-25)

The user explicitly requested a redesign referencing 小云雀、可灵 AI、有戏 AI, replacing the earlier generic dashboard styling. The current visual baseline is [studio-redesign.html](./studio-redesign.html); exported design images cover creation, overview, administration and mobile. [studio-redesign.md](./studio-redesign.md) records the research, decisions and acceptance criteria.

The earlier files under docs/原型设计 are retained as historical prototypes. Their indigo/emerald palette, rain animation and dashboard metric recipes are superseded by this baseline. Do not combine the old and new visual languages.

Product menus, routes, task/order/asset boundaries and business contracts remain unchanged. User-facing names remain 首页概览、创作、广场、任务、资产、回收站、钱包、帮助与工单. Do not add subscriptions, agents, API keys or features merely because a reference product has them.

The connected creator journey is defined in [creator-journey.html](./creator-journey.html) and [creator-journey.md](./creator-journey.md). The public product homepage `/` and editorial tutorial `/guides/:id` precede the authenticated workspace. `/app/overview` remains the private overview. 广场 now lists the same clearly labelled editorial tutorials; generic sample videos are not presented as generated case studies.

## One language, two surfaces

Client: a dark creator workspace focused on input materials, video results and iteration.
Admin: a light operational workspace focused on configuration, readable data, filtering and edits.

Both surfaces use the same typography, wordmark, warm amber brand family, icon language, spacing, control recipes and status meanings. A difference in working background must not become two unrelated brands.

| Token | Client | Admin / light baseline |
| --- | --- | --- |
| Canvas | 20 22 22 | 245 246 244 |
| Surface | 27 30 28 | 255 255 255 |
| Ink | 244 244 240 | 37 44 38 |
| Body | 216 222 216 | 54 63 56 |
| Muted | 162 170 166 | 100 112 103 |
| Line | 50 56 50 | 219 226 216 |
| Primary | 232 185 129 | 132 88 43 |
| Primary foreground | 37 34 28 | 255 255 255 |
| Card radius | 12px | 12px |
| Control / nav radius | 8px | 8px |

Brand accent is reserved for the principal action, selected navigation and focus. Statuses use semantic success/warning/danger tokens. Do not reuse brand color for success. Media overlays use a separate dark media-overlay token; ink becomes light in the client and cannot be used as a black overlay.

Use neutral surfaces, fine borders, little or no shadow. No ornamental neon gradients, sparkle icons on every action, fake badges, decorative canvas animation or repeated containers inside containers. Image/video content supplies the visual richness.

## Typography and layout

- Source Han Sans SC for all UI reading and headings; Inter for the wordmark only; JetBrains Mono selectively for money and IDs.
- Keep self-hosted fonts under frontend/public/fonts. Use existing system CJK fallbacks when a subset lacks a character.
- Page title: 25px / 500 on desktop, 22px on mobile. Section title: 15–16px / 500.
- Main controls and reading text: 13–14px; auxiliary labels: 11–12px. Avoid long text at 10px.
- Desktop header: 64px. Sidebar: 200px. Workspace content uses a fluid 24–40px horizontal gutter and a 1760px maximum; center it within the area remaining after the sidebar. Reserve scrollbars on both edges to keep that axis stable.
- Client nav row: 42px; admin nav row: 36px. Primary touch actions: at least 44px.
- Mobile header: 56px; 16px content gutters. Client retains bottom navigation with safe-area padding.
- Minimum supported width: 320px. Mobile drawers must close on navigation and Escape.
- Admin data tables scroll inside their container; never squeeze seven columns into vertical text.

### Responsive alignment refinement (2026-09-29)

Borrow Xiaomi's disciplined alignment, generous media scale and simple hierarchy, while retaining Sub2Video's brand, truthful media labels and existing palette. Header, hero foreground, section grids and footer share one outer content axis. Public foreground content uses the same 1760px ceiling and fluid gutter; the confirmed full-background revision above exempts background media from this width limit. Use an independent full-width background layer, not a translated hero inside a narrow wrapper. Homepage headline and primary action use the right foreground axis as refined above; the mode illustration and footer share balanced gutters. Long reading text keeps a local line-length limit rather than narrowing the entire page.

Workspace pages are named inline-size containers. Creation changes to a single column when actual content width is at most 840px; results and asset folders collapse based on their available area, not only viewport width. This prevents a desktop sidebar plus an internal sidebar or three narrow cards at tablet widths. Keep input before preview on phones, 16px outer gutters and clearance for the bottom navigation/safe area. Grid symmetry means consistent axes and spacing, not forcing forms and video previews to identical widths.

Verify 320, 390, 768, 1024, 1440 and 1920px viewports. Check both geometry (alignment, overflow, usable controls) and actual screenshots; desktop/mobile snapshot baselines alone miss the tablet and wide-screen gaps.

## Core page composition

### Creation

Centered Xiaoyunque-style composer (see [xyq-create-2026-10-13](./xyq-create-2026-10-13/)): hero title **和 Sub2Video 聊聊这一镜** with 创作 / 导演台 tabs (导演台 enters from within a work); one max-860px composer card for mode, required materials, prompt, **+ / @** material tools, **创作偏好** panel, explicit **估价** then **生成**; shortcut mode entries with icons beneath; **灵感参考** cards (labelled composition references, not delivered works); preview/results and recent filmstrip below. Mobile keeps the same single-column stack with a left-aligned hero.

Input sequence: mode, required source materials, prompt, preferences, estimate and submit. Carrier/model remain visible preferences inside 创作偏好. Supplier, API/workflow, cost and upstream identifiers remain hidden.

Empty preview: explain the next step. An image is a reference preview, never a simulated movie. Show video controls only for an actual delivered video URL. Recent results come from API data and navigate to real task details.

Estimate states: waiting, calculating, available, failed. A missing estimate is never ¥0.00. Superseded responses must not overwrite the latest selection.

### Overview and assets

Overview: three existing mode entrances, recent delivered video, active tasks, then compact balance/storage information. Modes use the real creation catalog for availability. No manufactured tasks or promotional statistics.

Assets: project identity, file count and recent context; preserve current folder model and actions. Use actual covers when available or a clear folder treatment. Never use sample photos as a user's work.

### Public tutorials and delivery

Public pages share the client tokens and wordmark. Use editorial headings, composition references, a small tutorial library and concrete preparation steps. Reference photos must be labelled as such, never as delivered video or verified generation results.

The product homepage is a single no-scroll viewport: full-bleed film, header with wordmark + **登录** only, right-aligned title and **开始创作**, and no homepage footer (2026-10-16). Do not restore mode cards, homepage tutorial/help/legal chrome, expanded tutorials, steps, FAQ, repeated kickers or closing CTAs. Tutorials, help and legal pages stay on their own routes. Browsing the homepage must not request private workspace APIs or start estimates/tasks.

The homepage, login and registration use the same self-hosted anime brand film and matching poster described in [auth-entrance.md](./auth-entrance.md). Do not add visible media credits or decorative captions to the entrance; provenance remains documented in ATTRIBUTION.md. Homepage desktop playback begins after first paint/load; mobile, reduced-motion and data-saving visitors retain the poster without a playback control. Pause when hidden or offscreen. A playback error retains the poster and working creation/tutorial links. Authentication retains its separate playback/retry controls. Promotional copy must reflect shipped capabilities: individual video shots, current estimates, task delivery and external editing of a complete film. Do not invent prices, generated case studies, customer counts or available online payments.

Tutorial links contain trusted editorial IDs only. Authentication preserves the internal destination. Existing drafts require explicit application before replacing prompt/settings. Actual capabilities come from the creation catalog; unavailable tutorial modes cannot silently switch to another mode. Images must be supplied by the creator.

Successful submission opens `/app/works/:id`. Show an actual video only when the task has a ready delivery URL. Preserve download and save actions when browser playback fails; absence of a delivery URL is a distinct pending/unavailable state. Saving requires a chosen project and retains errors in the dialog. Open the returned folder through `/app/assets?project=...&folder=...`; the page must restore this location after refresh.

### Administration

Concise page heading, primary action, tabs/filters, records, pagination, modal editing. Remove decorative count cards where the list/tabs already answer the question. Internal supply/cost details remain administrator-only.

### Login and registration

`/auth/login` and `/auth/register` share one continuous full-viewport film background with a focused overlaid form, right-aligned on desktop and centered on smaller screens (2026-10-08 revision, refined 2026-10-13 cinematic overlay). A local scrim protects text contrast; it must not become an opaque full-height right panel. Form fields use transparent underline controls on the film; the artistic Sub2Video wordmark sits beside the lead without a separate showcase headline column. Use the existing amber action and wordmark recipes; no floating dashboard card, fake social sign-in or decorative status metrics. The media sourcing and authentication behavior in [auth-entrance.md](./auth-entrance.md) remain relevant, but its previous left-media/right-form and compact-mobile-media composition is superseded.

The entrance media is the user-supplied anime creator/studio brand film and matching first-frame poster (2026-10-08). Use `creator-studio-loop.mp4` and `creator-studio-poster.jpg` on all three entrances. Authentication retains the short main headline but removes the explanatory paragraph, brand-media caption and redundant footer tagline. Legal links and a quiet, text-only playback control share one footer; do not restore decorative media SVGs. Record each source and its own rights separately in `frontend/public/brand/auth/ATTRIBUTION.md`; do not transfer the historical coast license or authorship to brand media, or present either as a verified customer result. Keep cover cropping at 58% horizontally on desktop and 30% below 1024px so the creator's face stays within the mobile crop. The processed 9.625-second H.264 loop has no audio track, faststart metadata and a short crossfade; minor transition softness remains, so it is not a claim of perfect seamlessness. Reduced-motion, data-saving and small-screen users start with the poster. Media failure never blocks authentication. Original media processing evidence is recorded in [anime-auth-background-2026-10-08.md](../testing/anime-auth-background-2026-10-08.md); release evidence is recorded separately.

Forms support native keyboard submission, password managers, password visibility and meaningful errors. Register only after public settings are loaded and registration is enabled; require explicit terms agreement. Preserve the internal destination across login/register, and distinguish an expired session from a temporary connection failure. A visually complete entrance does not establish backend, email delivery or commercial acceptance.

## Ownership and implementation

| Responsibility | Owner |
| --- | --- |
| Global values | shared/styles/tokens.css + tailwind.config.ts |
| Shared chrome / button / nav / dialog recipes | shared/ui |
| Domain visuals and behavior | features / entities |
| Composition only | pages / widgets |

Continue using Vue 3, TypeScript, Vite, Vue Router, Pinia, Tailwind 3.4, Reka UI, tailwind-variants, cn(), and Lucide.

Pages may compose layout utilities. They must not define visual color/shadow/radius/button recipes. No arbitrary visual Tailwind values, !important, or feature-specific overrides of shared components. Add public component variants only when at least two surfaces need them.

Feature CSS must be scoped by a feature root or unique namespace. Never rely on route CSS loading order. Dialogs and other portals inherit the current surface from the document root, including after client/admin navigation.

Existing legacy recipes in tokens.css are retained for unaffected components; place new component recipes in shared/ui or the owning feature rather than expanding that legacy block.

## Truthful states and accessibility

- All actionable controls have meaningful names and visible focus.
- Upload, estimate, submission, preview, empty, loading and error states have distinct copy.
- Balance, tasks and downloads come from APIs; no mock success in production pages.
- Keep diagnostic supplier details out of client error messages.
- Use proper video/image media, handle media failure, and preserve download/detail actions where supported.
- Preserve keyboard interaction and Reka focus management in modals.
- Design prototype photos and amounts are labelled examples; prototype is not a backend acceptance environment.

## Verification

Every UI change must pass lint:check, typecheck, relevant interaction tests, desktop/mobile inspection, and visual regression when primitives/layout change.

Screenshots use deterministic fixtures and locally loaded fonts. Intentional baseline updates must be reviewed visually. Do not mask layout mistakes by increasing screenshot tolerances.

UI mocks establish layout and interaction contracts only. They do not verify PostgreSQL/Redis, supplier execution, wallet accounting, real delivery or commercial readiness.
