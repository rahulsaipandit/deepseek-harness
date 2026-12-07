# Fork history: commits since diverging from upstream `deepseek-ai/deepseek-harness`

This documents every commit on `master` since the fork point from
`upstream/master`, in chronological order. Use it to understand *why* each
change exists before resolving merge/rebase conflicts against newer upstream
commits.

- **Fork point (merge-base):** `47f943859bef60e4160492346772ded9b24f765a`
- **Upstream remote:** `deepseek-ai/deepseek-harness` (`upstream`)
- **Origin remote (this fork):** `rahulsaipandit/deepseek-harness` (`origin`)
- Regenerate the commit list with: `git log --oneline --reverse $(git merge-base master upstream/master)..master`

## Quick map: what touches shared/upstream code vs. what's fork-local

Most of the fork's work lives in **new, fork-only directories** that upstream
does not have and therefore cannot conflict with:

- `dsh-plugins/*` — all first-party plugins added by this fork (imchat,
  vision-bridge, skillhub, browser-bridge, knowledge-hub, mcp-server,
  persona-scheduler)
- `docs/*` new files (`designCognitiveBrainForDSH.md`,
  `designCabinetButForSingleUser.md`, `dsh-base-bundle-boot-hang.md`,
  `CompareTools.md`, `adr/rp_dshPlugins.md`, this file)

A **small set of shared/core files** were modified in place and are the real
conflict surface against upstream changes:

| File | Changed by | Why |
|---|---|---|
| `packages/web/web-fetch-http/src/{index,policy,provider}.ts` | `9d9f947ba7` | SSRF hardening (see below) |
| `packages/web/web-fetch-http/tests/fetch-http.spec.ts` | `9d9f947ba7` | tests for the above |
| `packages/web/tool-web/tests/integration.spec.ts` | `a03caa4fc9` | fixed a pre-existing broken fixture blocking build |
| `apps/cli/src/plugin.ts` + `apps/cli/tests/plugin-junction-repair.spec.ts` | `a03caa4fc9` | plugin `inject` wiring fixes surfaced by live boot |
| `packages/client/connection/src/index.ts` + `tests/node-half.host.spec.ts` | `9d9f947ba7`, `a03caa4fc9` | related plumbing for the above two fixes |
| `packages/mcp/mcp-client/src/{connection,tools,resources}.ts` + tests | `d576f1ad6e` | added an on-demand MCP *resources* consumer, fixed zero-tools-server bug |
| `AGENTS.md`, `README.md` | `accded8c7f`, `a03caa4fc9`, `d576f1ad6e` | doc additions (plugin conventions, local-LLM FAQ, etc.) |
| `scripts/doc-budgets.manifest.json` | (incidental, bundled in the diff stat) | doc size budget bump |

When rebasing onto a newer upstream, watch these files first — everything
else under `dsh-plugins/` is additive and should apply cleanly as long as the
directory doesn't exist upstream.

## Commit-by-commit

### 1. `08eee4ef6b` — Add per-query graph expansion + memory consolidation; fix BM25-only score magnitude; document GBrain/cognitiveBrain adoption decisions
**Touches:** `dsh-plugins/knowledge-hub/*` only (fork-local), plus doc updates.

- **`memory_recall` graph expansion** (`graph-expansion.ts`, opt-in via
  `expandWithGraph`): walks one edge hop through the cached
  `concept-graph.json` from hybrid-search hits to surface notes connected by
  a shared concept/wikilink. No LLM call at query time — bounded in-memory
  walk, only paid when requested.
- **`memory_consolidate`** (`consolidation.ts`, new 6th knowledge-hub tool):
  on-demand redundancy reduction (supersede via existing contradiction
  check, merge via cosine similarity + union-find), dry-run by default,
  never deletes/rewrites — only adds a `supersededBy` frontmatter field.
  Deterministic conflict resolution added so a note can't be claimed by two
  proposals at once (contradiction wins over merge).
- **BM25-only scoring fix** in `memory-index.ts`: `applyRankedScores()` (used
  when embeddings are disabled) scored by rank only, making scores useless
  as a confidence signal; fixed with the same min-max normalization already
  used by `fuseHybrid()`.
- **Docs:** `designCognitiveBrainForDSH.md` §5.9/§10 and
  `designKnowledgeGraph.md` §7 record the adoption/rejection decisions made
  against the `cognitiveBrain` and `GBrain` reference projects. Adoption
  rule used throughout: keep a capability if its cost is zero/local/bounded
  and opt-in; reject if cost is automatic/unbounded or turns the vault into
  a black box (silent mutation/generation).

### 2. `d576f1ad6e` — Add MCP server + resources bridge, fix hybrid search ranking, adapt Playwright-style memory/RAG tests
**Touches:** new `dsh-plugins/mcp-server/*` (fork-local); shared
`packages/mcp/mcp-client/*` (conflict surface).

- **New plugin `dsh-plugins/mcp-server`**: exposes an allowlisted set of
  `ctx.tools` (default: knowledge-hub's 5 memory tools) as an authenticated
  MCP Streamable HTTP server — bearer-token auth, IP/token rate limiting,
  CORS, loopback trust bypass. 38 tests.
- **`packages/mcp/mcp-client`**: added an on-demand MCP *resources* consumer
  (`resources.ts` — synthetic `list_resources`/`read_resource` tools per
  server that advertises a resources capability) and fixed a bug where a
  server exposing zero tools (a legitimate resource-only server) failed the
  whole connection instead of being treated as an empty tool list.
- **`dsh-plugins/knowledge-hub`**: fixed two compounding hybrid-search bugs
  in `memory-index.ts` — `vectorSearch()` never passed Orama's `mode:
  'vector'`, so it silently ran a no-op fulltext search; and
  `fuseHybrid()`'s rank-only reciprocal-rank fusion discarded real
  similarity magnitude, making 3+-note ranking noise-dominated. Added a
  real-`ctx.tools.execute()` integration test suite adapted from
  `docs/packages/tests/testMemoryGoals.md`'s behavioral test plan.

### 3. `a03caa4fc9` — Fix plugin inject declarations found via live-boot verification
**Touches:** `apps/cli/src/plugin.ts`, `packages/client/connection/src/index.ts`,
`packages/web/tool-web/tests/integration.spec.ts`, `packages/web/web-fetch-http/src/policy.ts`
(type-error fix), various `dsh-plugins/*` README/src fixes.

- Live-booted a real web profile (not just unit tests against a stubbed
  Cordis context) and fixed what only fails at real boot:
  - `flight-search`, `vision-bridge`, `imchat` used `ctx.tools`/`ctx.fs`/
    `ctx.credentials`/`ctx.agents`/`ctx.userQuestions` without declaring
    them in `export const inject` — added the missing entries.
  - `browser-bridge`: `npm install` had never been run; several `execute`
    callbacks were missing the `ToolExecution` type annotation on `exec` —
    a build error only visible with real deps installed.
  - `imchat`: documented (not fixed) that it unconditionally registers
    itself as the `ctx.userQuestions` provider, which collides with
    `dsh-host-apiproxy`'s provider that `dsh-web-app` depends on — it can't
    run alongside the web UI, by design.
  - `web-terminal`: `inject` was correct, but no built-in bundle mounts
    `dsh-terminal`'s `ctx.terminals` provider — noted as an opt-in
    dependency profiles must add explicitly.
- Fixed two pre-existing repo build failures blocking any boot:
  `web-fetch-http/src/policy.ts` type error, a stale test fixture in
  `tool-web/tests/integration.spec.ts`.
- **`docs/dsh-base-bundle-boot-hang.md`** — see [Fork-local incident
  doc](#fork-local-incident-doc-dsh-base-bundle-boot-hangmd) below; this
  commit contains a **corrected root cause** (a prior draft wrongly blamed
  `@deepseek-ai/dsh-goal`; the speculative fix in
  `packages/goal/goal/src/index.ts` was reverted — confirmed clean diff).
  Real cause: `dsh-base` alone has no plugin that reads `--help`/task args
  (only the `dsh-headless`/`dsh-web-app` overlays do); a bare-`dsh-base`
  profile boots cleanly and then correctly idles waiting for input that
  never comes. Fix is an overlay bundle in the profile's bundle list, not a
  code change.
- **README.md** — added a "Configuring a local LLM in Settings → Models"
  FAQ (generic OpenAI-compatible custom-provider flow for Ollama/LM
  Studio/vLLM/llama.cpp).

### 4. `accded8c7f` — Part 1 - memory plugin
**Touches:** new `dsh-plugins/knowledge-hub/*`, `dsh-plugins/persona-scheduler/README.md`
(fork-local); `AGENTS.md`, `README.md`, `dsh-plugins/README.md` doc additions.

- First implementation of the **knowledge-hub** memory plugin: vault store,
  chunking, embedding, concept extraction/graph, wikilinks, frontmatter
  parsing, audit log, hybrid memory index, and a web concept-graph
  viewer/server. Full test suite alongside each module.
- `persona-scheduler/README.md` added as a design placeholder (see commit 6
  below for the reasoning that led here).

### 5. `88b80c296b` — Design custom cabinet
**Touches:** `docs/designCabinetButForSingleUser.md` only (new, fork-local doc).

- Analysis of the third-party "Cabinet" project (self-hosted, multi-tenant
  team AI workspace) vs. this harness's single-user, single-machine model.
  Finding: Cabinet has no real per-user data isolation (one shared
  password gate, no accounts/roles/per-document scoping) — by Cabinet's own
  "simple, stupid" design philosophy, not an oversight.
- **Decision:** dropped a planned multi-user-auth plugin from the fork's
  plan entirely; personas (Chief of Staff, CFO, Marketing, etc.) are
  treated as different hats one user's own agent wears over their own
  data, not separate principals needing isolation. Web-terminal auth
  simplified to a single optional shared secret.

### 6. `918fb3c870` — Built: dsh-plugins/browser-bridge/
**Touches:** new `dsh-plugins/browser-bridge/*` (host plugin + Chrome MV3
extension), `docs/CompareTools.md`, `dsh-plugins/README.md`,
`docs/adr/rp_dshPlugins.md` (fork-local).

- Hardened port of a third-party project (`Lum1104/dsh-browser`) into this
  repo's real plugin conventions — registered as a genuine Cordis plugin
  against `@deepseek-ai/dsh-host-webserver`/`dsh-host-apiproxy`, not a
  standalone service. 69/70 host tests pass (1 skipped, POSIX-only chmod
  assertion), 32/32 extension tests pass.
- Security posture independently verified by reading the source (not just
  trusting the sub-agent that built it): `verifyToken` uses UTF-8 byte
  comparison + `timingSafeEqual`, fails closed on length mismatch; the
  loopback-without-token shortcut requires *both* a loopback remote address
  *and* an `Origin: chrome-extension://` header (unforgeable by a web
  page); privileged methods (`credentials.*`, `settings.*`,
  `host.pickDirectory`) are pinned to loopback regardless of token
  validity; no reachable `postMessage`/`onMessageExternal` listener in the
  extension; token persisted via atomic temp-file+rename at `0600`, never
  accepted as a model tool argument; no tool builds a request URL from a
  field inside a response.
- Deliberately dropped vs. the original: iframe/multi-frame support,
  tab-affinity continuity, i18n — disclosed in both packages' READMEs.

### 7. `a4be5c5b73` — implemented skillhub as a first-party plugin at dsh-plugins/skillhub/
**Touches:** new `dsh-plugins/skillhub/*`, `docs/adr/rp_dshPlugins.md`,
`dsh-plugins/README.md` (fork-local).

- Confirms and documents DSH's skill-discovery architecture (filesystem
  `SkillRegistry` scan + two discovery surfaces: model-facing
  `<available_skills>` catalog via `dsh-tool-skill`, human-facing
  `SkillsApi.list()`/slash-trigger menu) before building on top of it.
- Confirms all plugins (including this fork's own) run in-process via
  Cordis — no per-plugin server/process boundary; a "skillhub" needing to
  talk to an external registry is just an outbound HTTPS call from the
  shared process, not new infrastructure.
- Built `dsh-plugins/skillhub` registering `skillhub_search/_install/_list/
  _uninstall` tools. Closes real gaps found in a third-party review of
  `cocofhu/skillhub` (no URL validation in `http.ts`; unverified install
  command run from unauthenticated GitHub release metadata in
  `self-update.ts`):
  - **No ZIP download/extraction at all** — registry contract is an
    itemized JSON list of `{path, content}` text files, eliminating
    zip-slip/decompression-bomb classes by construction.
  - **Same-origin by construction** — every request URL is built from the
    configured `registryUrl` + fixed paths, never from a response field;
    `registryUrl` must be `https:`; redirects refused outright.

### 8. `22610a10c4` — Built a new plugin at dsh-plugins/vision-bridge
**Touches:** new `dsh-plugins/vision-bridge/*`, `docs/adr/rp_dshPlugins.md`,
`dsh-plugins/README.md` (fork-local).

- Hybrid plugin combining reviewed strengths of two third-party projects
  (`dsh-plugin-mm-vision`, `visionDS`): a schema-scoped `describe_image`
  tool with no model-reachable destination URL/credential (closes
  visionDS's `--base-url`/`--api-key` gap), a configurable multi-provider
  catalog (MiMo/GLM/Ark/DashScope/Moonshot/OpenAI-compatible) tried in
  priority order, offline Windows/macOS OCR fallback, structured
  coordinate-annotated description prompt, content-hash response cache.
- Fixes relative to both source projects: local paths resolve through
  `ctx.fs` (same sandboxed seam as `read_image`) instead of raw
  `node:fs`; every image source is magic-byte sniffed and rejected if it
  doesn't match a real raster format; remote sources must be `https`;
  every provider key resolves through one named `ctx.credentials` ref (no
  silent first-key-found reuse across another tool's credential file).
- 59 vitest tests, `tsc --noEmit` and build clean.

### 9. `898b1f15e4` — How does it call LLM?
**Touches:** no code changes — a chat/research session (question about DSH's
LLM-calling architecture) recorded as a commit for history; no diff stat
beyond commit message.

- Documents (in the commit message, for future reference) DSH's LLM
  seam: everything routes through `ctx.llm` (`LlmRuntime`, Cordis
  service), provider adapters register via `registerAdapter()` and
  implement `stream(options): AsyncIterable<StreamChunk>`. Two ship in
  this repo: `dsh-llm-deepseek` (direct fetch+SSE, text-only — rejects
  image content) and `dsh-llm-pi-ai` (library-backed, supports images when
  the resolved model is vision-capable). Confirms the message format is
  multimodal-ready (`ImageBlock` in `ContentBlockMap`) even though the
  DeepSeek adapter itself doesn't send images.

### 10. `8259751704` — Add Slack plugin
**Touches:** new `dsh-plugins/imchat/*` (fork-local).

- Built `dsh-plugins/imchat/` per an ADR, with mock Telegram and Slack APIs
  for tests. Core: `identity-registry` (default-deny allowlist),
  `state-store` (atomic JSON persistence — fixed a real read-modify-write
  race under concurrent writes), `session-router` (one DSH session per
  chat, idle eviction, restart-safe), `approval-relay` (renders
  approval/question prompts as chat buttons, fail-closed on
  timeout/disconnect). Adapters: `telegram.ts` and `slack.ts` fully
  implemented (real HTTP client / Web API + injectable Socket Mode seam);
  `whatsapp.ts` is an honest stub (throws `WhatsAppNotImplementedError`
  rather than faking Baileys' pairing protocol). 41 tests, all against real
  code paths (only transports are mocked, not the adapters).
- **Design correction during this commit:** discovered
  `@deepseek-ai/dsh-user-approval`'s real API is a Cordis waterfall event
  (`ctx.on('approval/request', ...)`), not a `registerProvider()`
  singleton like `ctx.userQuestions` — so approval answerers compose, but
  question providers don't. `registerProvider()` allows exactly one
  provider per context, and `ApiProxy` already holds that slot whenever a
  normal web/VS Code client is attached, with no in-process way to
  piggyback on its broadcast. **Scoped v1 explicitly to a dedicated
  chat-only host** (added as a named non-goal, not silently assumed to
  coexist with the web UI) — this is the same constraint documented again,
  and confirmed as a real deployment limitation, in commit `a03caa4fc9`
  above.

### 11. `9d9f947ba7` — Fix security issues in harness
**Touches:** `packages/web/web-fetch-http/src/{index,policy,provider}.ts`
and its tests (shared/core — conflict surface); `packages/client/connection/src/index.ts`.

Fixes two issues from a security review of `packages/web/web-fetch-http`:

- **Constructor crash (critical)**, `provider.ts:52-58`: `destinationAllowlist`
  was assigned in a field initializer that ran *before* the parameter
  property `limits` was set, crashing the constructor. Moved the
  assignment into the constructor body after `limits` exists.
- **IPv4-mapped IPv6 SSRF bypass**, `policy.ts:51-65`: the denylist was
  checked per address-family only, so an attacker-controlled DNS answer of
  `::ffff:169.254.169.254` (family `6`) skipped all IPv4 metadata/private
  rules. Added `expandForPolicyCheck` so such an address is checked both as
  the IPv6 literal and as its embedded IPv4 form.
- Also: wrapped `dns.lookup` failures in `WebError('WEB_BLOCKED_URL', ...)`
  for consistent error handling; updated a stale doc comment claiming SSRF
  blocking was deferred.
- **What was already solid before this commit** (from the original
  staged diff this commit builds on): default `destinationPolicyMode:
  'block-private'`; every resolved address checked against a denylist
  (RFC1918, loopback, link-local, CGNAT `100.64.0.0/10`, multicast, `::1`,
  ULA, AWS/GCP/Azure + Alibaba metadata IPs); the chosen IP pinned into the
  actual `http(s).request` via a custom `lookup()` callback (closes the
  DNS-rebinding gap between check-time and connect-time); redirects re-run
  the full validate+resolve+same-origin check on every hop.
- **Explicitly out of scope / still open** (flagged, not fixed, in this
  commit): non-loopback auth model, the dynamic-code-execution trust
  boundary, and the unsandboxed shell — three other findings from the same
  review, unrelated to this diff.

## Fork-local incident doc: `dsh-base-bundle-boot-hang.md`

Not a commit in its own right, but worth calling out because it was
**revised with a retraction** across two commits (`a03caa4fc9` and
`d576f1ad6e` touch it): an earlier draft blamed `@deepseek-ai/dsh-goal` for
a boot hang on a bare `dsh-base` profile. That diagnosis was wrong. The
real cause is that `dsh-base` alone has no plugin that reads CLI
task/`--help` args — only the `dsh-headless`/`dsh-web-app` overlay bundles
do — so a bare profile boots cleanly and then correctly idles forever
waiting for input that will never arrive. The fix is adding an overlay
bundle to the profile, not a code change; the speculative fix in
`packages/goal/goal/src/index.ts` was reverted. If upstream ever touches
`packages/goal/goal/src/index.ts` in a way that looks related to this,
check this doc first — the fork's current state there should match
upstream exactly (no lingering fork-specific change).

## Conflict-resolution guidance

1. **Merging/rebasing `dsh-plugins/*` or new `docs/*` files:** should be
   conflict-free — these paths don't exist upstream. Just re-apply.
2. **`packages/mcp/mcp-client/*`:** the fork added a whole new
   `resources.ts` capability and a zero-tools-server fix in
   `connection.ts`/`tools.ts`. If upstream refactors this package, the
   resources consumer needs to be re-ported onto the new shape, not just
   diffed in.
3. **`AGENTS.md`, `README.md`:** fork additions are appended sections (local
   LLM FAQ, plugin conventions bullet). Should merge line-wise without
   semantic conflict in most cases.
4. **`packages/web/web-fetch-http/*` and `packages/client/connection/*`:**
   as of the 2026-08-27 sync (below), these now match upstream exactly —
   the fork's parallel implementations were retired in favor of upstream's.
   Future upstream changes here should apply cleanly; if this fork adds new
   security-hardening work in these packages again, prefer opening it as a
   PR against upstream rather than carrying it fork-side, to avoid
   recreating this conflict.
5. **`packages/interaction/legal-skills-tools`, `packages/client/ui-legal-skills`,
   `.agents/skills/patent-*` (the legal-skills feature, uncommitted WIP as of
   the 2026-09-05 sync):** these are new fork-only packages/directories, so
   they merge cleanly by themselves — the risk is entirely in the *shared*
   files this feature reaches into, none of which are unique to legal-skills
   but all of which upstream can rename or restructure independently. Check
   these four things every sync, in this order:
   - **Where `JsonValue` lives.** `legal-skills-tools/src/{types,run-stage,gate-status}.ts`
     import it; it moved once already (`@deepseek-ai/dsh-session` →
     `@deepseek-ai/dsh-util-values`, sometime in the 984 commits landed
     2026-09-05) with no deprecation shim. Symptom: `tsc` module-not-found
     or a type mismatch on `JsonValue`/`isJsonValue`. Fix is a grep-and-replace
     of the import path plus updating the package's tsconfig project
     reference and `package.json` dependency — the *type* itself hasn't
     changed shape across the move so far, only its home package.
   - **`packages/api/remotes/src/remote-events.ts`'s forwarded-event
     allowlist.** This is "the one home of this application's forwarded-Host-event
     allowlist" per its own header comment — `legal-intake/request` (the
     Cordis waterfall event `ctx.legalIntake` uses, mirroring
     `user-questions/request`/`approval/request`) is registered there with
     `mode: 'waterfall'`, plus a type-only side-effect import of
     `@deepseek-ai/dsh-legal-skills-tools` in both `src/index.ts` (host) and
     `src/client/index.ts` (client, via the `/types` subpath) so the event's
     Cordis `Events` augmentation is actually in-program. If upstream
     restructures this allowlist file or the `TypertRemoteEventSelection`
     mechanism it feeds, the entry and both side-effect imports need to be
     re-derived against the new shape, not just copy-pasted back in.
   - **`tsdown.config.ts` in `packages/client/ui-legal-skills`.** Every
     `client/ui-*` package needs this one-liner
     (`clientBundle('@deepseek-ai/dsh-client-ui-legal-skills', ['lib/types/index.js'])`,
     copied from `packages/client/ui-skill/tsdown.config.ts`) or the
     host-face build falls back to a generic entry glob and fails outright.
     If upstream changes the `clientBundle` helper's signature or the
     convention it's built on, re-derive this file from whatever the current
     `ui-skill`/`ui-approval` version looks like rather than assuming the
     one-liner shape is stable.
   - **The three preset `agent.cordis.yml` files**
     (`packages/preset/agent-presets/presets/{standard,cordis,ptc}/agent.cordis.yml`)
     each carry a `legal-skills-tools` row next to `tool-ask-user`, and
     `packages/bundle/web-app/cordis.patch.yml` carries a `ui-legal-skills`
     row next to `ui-skill` — plus matching `package.json` dependency entries
     in `packages/api/remotes`, `packages/bundle/web-app`, and the three
     preset files' consuming apps. If upstream reshuffles where `tool-ask-user`/
     `ui-skill` are composed (e.g. moves a tool from per-preset composition
     into the shared base bundle), move this feature's rows the same way
     rather than leaving them pinned to the old location.
   As of the 2026-09-05 sync, reconciling all four took two small fixes
   (`JsonValue` import path, missing `tsdown.config.ts`) with zero textual
   merge conflicts, and both were caught immediately by `tsc --noEmit` and a
   build attempt — always re-run those two before assuming this feature
   survived a sync untouched.

## 2026-08-27 sync with upstream: two independently-rewritten security layers

Merging `upstream/master` (1933 commits ahead of the fork point) into this
fork's `master` (11 fork commits) surfaced two files/clusters where **both
sides had independently rewritten the same security-critical subsystem**
after apparently similar internal reviews, with genuinely different designs
— not a textual conflict that line-merges, an architectural one. Both
were resolved by **adopting upstream's implementation outright** and
retiring the fork's parallel version. Documented here so future syncs don't
need to re-litigate this.

### Cluster 1: SSRF / destination-policy layer

Files: `packages/web/web-fetch-http/src/{index,policy,provider}.ts`,
`packages/web/web-fetch-http/tests/fetch-http.spec.ts`,
`packages/web/tool-web/tests/integration.spec.ts`.

| | Fork's approach (`9d9f947ba7`) | Upstream's approach (adopted) |
|---|---|---|
| Model | **Denylist**: block known-private/metadata ranges (`BlockList` of RFC1918, loopback, link-local, CGNAT, cloud metadata IPs, `::1`, ULA) | **Allowlist**: `isPublicIpAddress()` via `ipaddr.js` — only admit addresses that are globally-unicast-public |
| IPv4-mapped IPv6 (`::ffff:169.254.169.254`) | Explicit `expandForPolicyCheck()` fix, checks both representations | Handled natively — `isPublicIpAddress` unwraps `isIPv4MappedAddress()` before range-checking |
| NAT64/DNS64 (an IPv6-only resolver silently routing to a private IPv4 via a `64:ff9b::/96`-style prefix) | **Not handled** | Full RFC 6052/7050 handling: discovers the active NAT64 prefix via `ipv4only.arpa`, and rejects a translated destination that resolves to a private IPv4 |
| Config surface | `destinationPolicyMode: 'block-private' \| 'allowlist'` + `destinationAllowCidrs` (operator can widen access to a private CIDR range) | No config knob — always public-only, no allowlist escape hatch |
| Transport | Raw `node:http`/`node:https` + custom `lookup()` to pin the resolved IP | `undici` + a `network.ts` module (`publicHttpNetwork`) that resolves once and pins per-request |

**Pros of the fork's denylist approach:** simpler mental model (deny the
known-bad list); supports an explicit CIDR allowlist escape hatch for
operators who deliberately want to reach an internal service.
**Cons:** denylists are inherently incomplete — this session's own dependency
check confirmed it has no NAT64 handling, so an IPv6-only DNS64 resolver
could route the provider to a private IPv4 destination undetected; the
allowlist escape hatch is also a foot-gun (a misconfigured
`destinationAllowCidrs` silently reopens SSRF).

**Pros of upstream's allowlist approach:** an allowlist of "known-public"
is safer by construction than a denylist of "known-private" (fails closed
on anything unrecognized, including future private-range allocations);
closes a real gap (NAT64) the fork's review never surfaced.
**Cons:** no operator escape hatch if a deployment genuinely needs to reach
a private/internal HTTP target — that use case is simply unsupported now.

**Decision: adopted upstream's approach wholesale.** Both models fully
solve the IPv4-mapped-IPv6 bypass the fork's review found, so on security
terms they're equivalent for that specific gap; upstream is measurably
more thorough (NAT64). Per the standing instruction to minimize future
merge friction, the fork's parallel implementation (`resolveDestination`,
`compileDestinationAllowlist`, `expandForPolicyCheck`, the
`destinationPolicyMode`/`destinationAllowCidrs` config fields) was dropped
entirely rather than reconciled line-by-line. Verified via repo-wide grep
that nothing outside `web-fetch-http` itself depended on the dropped
identifiers except one test call site
(`packages/web/tool-web/tests/integration.spec.ts`), which was updated to
drop the now-nonexistent config fields (matching upstream's own version of
that same test).

### Cluster 2: Remote-RPC authentication layer

Files: `packages/client/connection/src/index.ts`,
`packages/client/connection/tests/node-half.host.spec.ts`.

| | Fork's approach (`9d9f947ba7`) | Upstream's approach (adopted) |
|---|---|---|
| Auth model | Bearer token (`remoteAuthMode: 'none' \| 'bearer'`, `remoteAuthTokens`, configurable header) | Browser session cookie, exchanged via `BrowserAuth` (`cookieMaxAgeDays`, default 30-day lifetime) |
| Loopback trust | Loopback requests bypass auth entirely (no token required) | **Uniform** — even a loopback request must present a valid session cookie; a request whose Host claims `localhost` still gets 401 without one |
| Rate limiting | Fork's own `FixedWindowRateLimiter` gating non-loopback requests | None visible in the merged file — likely superseded by cookie-exchange being the gate itself |
| Privileged-method pinning | Explicit `PRIVILEGED_METHODS` set (settings/credentials/native-dialog methods) re-checked against the real socket peer, independent of bearer-token validity | Not present as a separate concept — folded into the uniform `requestRejection()` check |
| WebSocket downlinks | Fork registered `MUX_EVENTS_PATH`/`HOST_EVENTS_PATH` upgrade routes gated by the same auth+rate-limit checks, under `ctx.inject(['apiProxy'], ...)` | Not present in `index.ts`; `ctx.inject(['attachments'], ...)` only asserts image body capacity — mux/host event delivery is evidently handled elsewhere upstream (not investigated further) |

**Pros of the fork's bearer-token approach:** works for non-browser callers
(CLI scripts, service-to-service) without a cookie exchange step; explicit
privileged-method pinning is a defense-in-depth layer independent of the
main auth check; loopback-without-auth is convenient for local dev/curl.
**Cons:** loopback-without-auth is also the weaker security posture — the
merged upstream test (`requires authentication uniformly over a real HTTP
request`) demonstrates exactly the class of bug this trades away, a
client-controlled `Host: localhost` header reaching a privileged method
without ever proving who's asking; a bespoke rate limiter and bespoke
privileged-method list are more surface to keep in sync as the method list
grows.

**Pros of upstream's cookie approach:** uniform enforcement — no
loopback special-case to get wrong; a session-token exchange (backed by
`@deepseek-ai/dsh-credentials`) is the same primitive the rest of the host
already uses, rather than a second auth mechanism.
**Cons:** browser-cookie auth doesn't obviously serve a non-browser bearer
caller (e.g. a script hitting the API directly with a static token) — if
the fork's imchat/browser-bridge plugins or any headless automation assumed
bearer-token access, they'd need to be re-checked against the cookie model
(none currently do, per this session's dependency check).

**Decision: adopted upstream's approach wholesale**, for the same
future-merge-friction reason. Confirmed via repo-wide grep that no
`dsh-plugins/*` code, doc, or config references `remoteAuthMode`,
`remoteAuthTokens`, `remoteAuthHeader`, `remoteRateLimitWindowMs`,
`remoteRateLimitMaxRequests`, `MUX_EVENTS_PATH`, or `HOST_EVENTS_PATH` — the
fork's own test suite (`node-half.host.spec.ts`) was the only consumer, and
it was replaced with upstream's version of the same file. **Verified:** the WebSocket mux/host-event downlink functionality the
fork's `ctx.inject(['apiProxy'], ...)` block provided does have a current
upstream equivalent — it was not dropped, just relocated. Upstream split
this out of `packages/client/connection` entirely into a new
`packages/api/gateway` package (part of a larger upstream refactor visible
in the commit log: "refactor(api): remove ApiProxy package",
"refactor(connection): own RPC transport contracts", etc.). See
`packages/api/gateway/src/index.ts`, which registers its own
`REMOTE_STREAM_MUX_PATH` WebSocket upgrade route via a
`RemoteStreamMuxServer`, gated through the same Gateway auth path. No
functionality gap from adopting upstream's `connection/index.ts` wholesale.

### Pre-existing i18n pairing gate gap (unrelated to the merge, surfaced by it)

Committing the merge hit `verify-translation-pairing` (a pre-commit hook):
~50 fork-added files (`dsh-plugins/*/README.md`, `docs/designCognitiveBrainForDSH.md`,
`docs/CompareTools.md`, `docs/adr/rp_dshPlugins.md`, the vendored
`docs/packages/cognitiveBrain/**` reference tree, etc.) have never had a
paired `.zh.md` Chinese translation, violating this repo's bilingual-docs
contract (`docs/i18n/README.md`). This gate already existed at the fork
point — it's pre-existing fork debt, not something this merge introduced;
it only surfaced now because this was the first commit to actually run the
hook against these files. **Decision (explicit user instruction): added
these paths to `scripts/translation-pairing.manifest.json`'s `excluded`
list** (`dsh-plugins/`, `docs/packages/`, plus each individual fork-only
`docs/*.md`) rather than writing ~50 Chinese translations, to unblock the
commit. This is a pragmatic deferral, not a permanent policy decision —
revisit if these docs are meant to be user-facing outside the fork.

Two files were genuinely fixed rather than excluded, since they already had
real `.zh.md`/`.i18n.yaml` pairs the gate wants kept: `README.md` and
`packages/mcp/mcp-client/README.md`. Both needed their Chinese counterparts
patched to cover content this session's own conflict-resolution edits
introduced, then re-recorded with `verify-translation-pairing --write`.
Fixing `README.md`'s pairing also surfaced a **pre-existing, unrelated
defect**: the "Run from `npm`" section's code fence contained an unclosed,
scrambled dump of raw agent notes (duplicate/contradictory install
instructions, a `docs/designCognitiveBrainForDSH.md` reference, etc.) that
predates this merge entirely (confirmed present in the fork's pre-merge
commit `08eee4ef6b`) — fixed as part of this pass since the gate wouldn't
pass otherwise; see the `README.md` diff in this merge commit.

### Post-merge test verification (Cognitive Brain / Knowledge Graph integration)

Before committing, the packages implementing the fork's memory/knowledge-graph
feature set (`dsh-plugins/knowledge-hub`, `dsh-plugins/mcp-server`) and the
shared packages this merge actually rewrote (`packages/mcp/mcp-client`,
`packages/web/web-fetch-http`, `packages/client/connection`,
`packages/web/tool-web`) were built and tested directly (`tsc`/`vitest`),
scoped to what the merge could plausibly have broken — not a full
monorepo-wide test run (265 workspace packages), which was out of scope for
a merge-conflict verification pass.

| Package | Build | Tests |
|---|---|---|
| `dsh-plugins/knowledge-hub` | clean | 118/118 passed (15 files) |
| `dsh-plugins/mcp-server` | clean | 37/37 passed, 1 pre-existing skip (4 files) |
| `packages/mcp/mcp-client` | — | 110/110 passed after one fix (below) |
| `packages/web/web-fetch-http` + `packages/client/connection` + `packages/web/tool-web` | — | 261/261 passed |

**One real regression found and fixed:** `packages/mcp/mcp-client/tests/resources.spec.ts`
(the fork's own test file for the resources-bridge feature added in
`d576f1ad6e`) imported a symbol `CallId` from `@deepseek-ai/dsh-llm` that
upstream renamed to `ToolCallId` somewhere in the 1933 merged commits.
Every *other* test file in the same package already used `ToolCallId` —
confirming this was upstream's rename, not a naming choice this session
introduced — so `resources.spec.ts` alone had gone stale. Fixed by renaming
the import and local helper to `ToolCallId` in that one file.

**A near-miss, deliberately reverted:** `dsh-plugins/mcp-server/src/index.ts`
and `dsh-plugins/knowledge-hub/tests/agent-chat-integration.test.ts` also
reference `CallId` from `@deepseek-ai/dsh-llm`. Applying the same rename
there first *looked* like the same fix — but these `dsh-plugins/*` packages
are standalone npm packages with their own pinned `node_modules`
(`dsh-plugins/README.md`'s live-boot notes: kept outside the pnpm workspace
on purpose, installed the way an external community plugin would be), and
their installed `@deepseek-ai/dsh-llm` copy is an older published version
that still exports `CallId`, not `ToolCallId`. Renaming would have broken
a currently-working build against a dependency that doesn't exist yet in
what they actually have installed. Reverted both files back to `CallId`.
**This is a real latent risk to flag, not a bug to silently fix**: the day
either plugin's `@deepseek-ai/dsh-llm` dependency gets bumped to a version
built from current upstream source, both will break with the same
`TypeError: CallId is not a function` `resources.spec.ts` hit here — worth
a `CallId` → `ToolCallId` grep across `dsh-plugins/*` at that time.

## 2026-09-05 sync with upstream: 984 commits, one real conflict, all stale-artifact bugs

Merge commit `93a19f8f0d`. `upstream/master` had advanced 984 commits since
the 2026-08-27 sync (through the `dsh-0.1.3-alpha.1` release). Unlike that
sync, this one hit exactly **one real textual conflict** (`AGENTS.md`) —
everything else the fork touches (`dsh-plugins/*`, the previously-adopted
`web-fetch-http`/`connection`/`mcp-client` state) merged cleanly, confirming
guidance item 4 above: retiring the fork's parallel security implementations
in favor of upstream's did in fact stop them from being a recurring conflict
surface.

**The `AGENTS.md` conflict:** the fork's appended LLM/skills paragraphs sit
immediately before a section upstream renamed (`## Pre-release stance:
foundation over blast radius` → `## Pre-stable APIs and released Session
data`, with materially different body content — a Session-migration-doc
policy replacing the old `SESSION_FORMAT_VERSION` wording). Resolved by
keeping the fork's paragraphs and taking upstream's section wholesale. While
resolving it, also fixed a **staleness bug already present in the fork's own
text**: the skills paragraph cited `SkillsApi.list` (`packages/host/apiproxy`)
as the UI-facing skill catalog — that package no longer exists (see below);
the catalog is now `packages/api/session-controller/src/skill-catalog.ts`,
part of upstream's "remove ApiProxy package" refactor. Updated the doc to
match.

**A large uncommitted WIP was in progress when this sync started**
(`packages/interaction/legal-skills-tools`, `packages/client/ui-legal-skills`,
`.agents/skills/patent-*`, wiring edits across `packages/api/remotes`,
`packages/bundle/web-app`, `packages/preset/agent-presets/presets/*`,
`packages/interaction/README.md`). It was stashed before merging, and
restored after — but getting a clean build required re-deriving a
merge-only lockfile/config state first (temporarily setting the two new
package directories aside, reverting the WIP's inline edits to the six
shared files above back to pure-merge content, regenerating
`pnpm-lock.yaml`, committing, then re-applying the WIP edits and
regenerating the lockfile again) so the merge commit itself doesn't carry
unrelated in-progress feature work. Two genuine breaks in that WIP surfaced
by the merge, fixed as part of restoring it (left uncommitted, same as the
rest of the WIP):
- `JsonValue` moved from `@deepseek-ai/dsh-session` to
  `@deepseek-ai/dsh-util-values` sometime in the 984 commits;
  `legal-skills-tools/src/{gate-status,run-stage,types}.ts` still imported
  it from the old location. Re-pointed the imports, the package's tsconfig
  project reference, and added `dsh-util-values` to its `package.json`.
- `packages/client/ui-legal-skills` was missing the package-local
  `tsdown.config.ts` every other `client/ui-*` package has (the one-liner
  `clientBundle('@deepseek-ai/dsh-client-ui-legal-skills',
  ['lib/types/index.js'])` pattern, see `packages/client/ui-skill/tsdown.config.ts`).
  Without it, a host-face build falls back to the generic top-level entry
  glob and fails outright instead of correctly no-op'ing (client UI packages
  build only in the client-face pass). Added it.

**Stale build artifacts, not merge conflicts, caused every build failure
in this sync.** None of these are upstream's fault or specific to this
merge — they're pre-existing local-disk cruft this sync happened to expose
by being the first full clean rebuild in a while:
- `packages/host/apiproxy/` was an orphaned directory: no `package.json`,
  only a stray `node_modules/`. It matched tsdown's `packages/*/*` workspace
  glob; with no local `package.json` to find, tsdown's lookup climbed up to
  the repo root's own `package.json` (`@deepseek-ai/dsh-root`) and tried to
  build using the orphan's directory as cwd, which has no entry files —
  producing a confusing `[@deepseek-ai/dsh-root] Cannot find entry` error
  that has nothing to do with the actual root package. Deleted (fully
  untracked, safe).
- The same pattern recurred for nine more orphaned directories once that
  one was cleared, each a leftover `lib/`+`node_modules/` from a package
  upstream since renamed or removed: `packages/client/{runtime,schema-form,
  web-react}`, `packages/code-runtime/code-runtime-python`,
  `packages/examples/{acp-demo,agent-spine-demo,jsonrpc-demo}`,
  `packages/session/session-persistence-sqlite`,
  `packages/subagent/tool-subagent-report`,
  `packages/test-support/acp-snapshot`. All deleted (fully untracked).
- **Important finding, not a bug:** the repo root package
  (`@deepseek-ai/dsh-root`) is *never* actually supposed to build itself as
  a package — `tsdown.config.ts`'s top-level `entry`/`outDir` exist only to
  supply defaults to workspace members (`resolveWorkspace()` never appends
  the invoking config to its own returned member list once `workspace:` is
  set). Every prior appearance of a real `[@deepseek-ai/dsh-root] Build
  complete` log line in this session was misattribution from a
  still-remaining orphan directory (see above) that happened to have stale
  real content satisfying the entry glob, borrowing root's package name
  purely because that's whose `package.json` the orphan's upward lookup
  found. Once every orphan was cleaned up, `dsh-root` stopped appearing in
  build output at all — correctly, since it was never a real target.
- Also cleared `tsconfig.host.tsbuildinfo`/`tsconfig.client.tsbuildinfo`
  (incremental `tsc -b` caches) each time, since they can mask a package's
  need to rebuild after its dependencies' exports change shape.

**Verified**, matching the previous sync's scope (packages the fork's
history flags as the real conflict surface, plus the WIP's two new
packages): `build:lib:host` and `typecheck:contracts-ready` both clean;
`vitest run` — 412/412 passed across `dsh-plugins/knowledge-hub`,
`dsh-plugins/mcp-server`, `packages/mcp/mcp-client`,
`packages/web/web-fetch-http`, `packages/client/connection`,
`packages/web/tool-web`, `packages/api/remotes`,
`packages/interaction/legal-skills-tools`, `packages/client/ui-legal-skills`.
No `CallId`/`ToolCallId` regression this time (the fork's own `resources.spec.ts`
already uses `ToolCallId` from the previous sync's fix).

**Independent follow-up re-check of the legal-skills WIP specifically**
(separate pass, after the merge commit above landed): re-ran `tsc --noEmit`
on `packages/interaction/legal-skills-tools` and `packages/client/ui-legal-skills`
individually, `tsc -b` on `packages/api/remotes` (both `tsconfig.host.json`
and `tsconfig.client.json`, since that's where the `legal-intake/request`
Remote-event wiring lives), `oxlint` across all four touched source trees,
and `vitest run` scoped to the two new packages (4/4 passing, the
`buildIntakeSections` intake-parser suite) — all clean, confirming the two
fixes above (`JsonValue` import path, `tsdown.config.ts`) were complete and
nothing else in this feature regressed. See item 5 in "Conflict-resolution
guidance" above for what to re-check next time.

## 2026-09-13 sync with upstream: 1301 commits, mostly CI-policy and i18n-debt conflicts

Merge commit `c88eb9d4ab`, plus a lockfile-staging follow-up `b75026c549`.
`upstream/master` had advanced 1301 commits since the 2026-09-05 sync
(through `dsh-v0.1.5-rc.2`). By this point the legal-skills-tools/
ui-legal-skills WIP from the previous sync had already been committed
(`8bec04be3d`), and this fork had also committed
`9e98579933 Commit out Github actions to avoid getting charged by Github`
(all 18 `.github/workflows/*.yml` fully commented out) — the first fork
commit in this series to touch a category of file upstream also actively
edits every release.

**`.github/workflows/*` conflicts (11 files) — resolved by policy, not
by diffing content.** Both HEAD and upstream had changed these files, but
on fundamentally different axes: upstream keeps evolving live CI logic;
HEAD's only change was commenting out every line to stop GitHub Actions
billing. Line-merging the two would either re-activate CI (defeating the
fork's explicit policy) or produce a broken hybrid. Resolution: for the 9
files that still exist on both sides, kept HEAD's fully-commented content
outright (`git checkout --ours`), discarding upstream's edits to logic that
will never run in this fork anyway. `landlock-run.yml` was a modify/delete
conflict — upstream deleted it as part of `refactor(native): rename package
family to node-addon-system`, actually a rename to the new
`node-addon-system-release.yml` (confirmed via `git log --follow`). Accepted
the deletion, then took upstream's new file content for the rename target
and commented it out entirely to match the same policy, rather than
resurrecting the old commented file under its old name. **Standing
guidance for future syncs:** treat every `.github/workflows/*` conflict
this way by default — take upstream's file (or the rename target) and
comment it out fresh, never re-diff HEAD's stale commented copy against
new upstream logic line-by-line.

**`packages/bundle/web-app/package.json`:** trivial duplicate — HEAD had
`ui-legal-skills` inserted next to `ui-input-trigger`/`ui-reference`, and
upstream had moved those same two lines elsewhere in the file (still
present, just reordered). Kept only the fork's `ui-legal-skills` line;
dropped the now-duplicate `ui-input-trigger`/`ui-reference` pair.

**`packages/mcp/mcp-client/README.zh.md` + its `.i18n.yaml`:** same
resources-bridge-wording conflict as the 2026-09-05 sync (upstream
periodically reintroduces its "tools-only, resources deferred" phrasing
upstream of where the fork's bridge line sits) — same resolution, keep the
fork's wording, matching the English README's already-merged text.

**Pre-existing bilingual-docs debt surfaced by the pre-commit gate, not by
the merge:** `packages/interaction/legal-skills-tools/README.md` (added in
the previous sync's WIP) never had a `README.zh.md` counterpart or a
language switcher on either side — the `translation-pairing` gate only
caught it now because this was the first commit to touch
`packages/interaction/README.md` (adding the `legal-skills-tools` catalog
row) since that row was originally added without re-recording the pairing
hash. Fixed both: wrote `legal-skills-tools/README.zh.md` (with `English |
[中文]`/`[English] | 中文` switchers on both sides, matching every other
`packages/interaction/*` package), added the missing catalog row to
`packages/interaction/README.zh.md`, and re-recorded both pairs with
`verify-translation-pairing --write`. Left `docs/legal-skills-design.md`
(and two other pre-existing fork docs) unaddressed — those are flagged only
by the broader corpus-wide check in doc-sync, not the staged-files
pre-commit gate, and were already debt before this sync touched anything.

**One process mistake, caught and fixed in a follow-up commit:** after
resolving conflicts, `pnpm install --no-frozen-lockfile` was run to refresh
`pnpm-lock.yaml` for the two legal-skills packages, and the build/test
verification below ran against that correctly-installed state — but the
regenerated lockfile was never `git add`ed before the merge commit, so the
commit captured a stale pre-install lockfile missing those two packages'
entries (node_modules and the committed lockfile briefly disagreed).
Caught by re-diffing `pnpm-lock.yaml` against HEAD right after committing;
fixed with a small immediate follow-up commit rather than amending.
**Standing guidance:** after any `pnpm install` during conflict resolution,
explicitly re-stage `pnpm-lock.yaml` right before committing, don't assume
an earlier `git add` from before the install still reflects the file on
disk.

**Verified**, same scope as the previous two syncs: `build:lib:host` and
`typecheck:contracts-ready` clean; `vitest run` — 447/447 passed across
`dsh-plugins/knowledge-hub`, `dsh-plugins/mcp-server`,
`packages/mcp/mcp-client`, `packages/web/web-fetch-http`,
`packages/client/connection`, `packages/web/tool-web`,
`packages/api/remotes`, `packages/interaction/legal-skills-tools`,
`packages/client/ui-legal-skills`.

## 2026-11-22 sync with upstream: two merges (6577 + earlier-in-flight commits), CI policy again, three fork-local packages broken by upstream API drift

Branch `sync/upstream-2026-10-18` (named for the day the first merge was
started; it carried the whole 2026-11-22 sync). On 2026-12-06 it was
fast-forwarded into `master` (`001ff6fa9e`) and the branch deleted; local
only, `master` is not yet pushed. This sync was picked up mid-flight: an
earlier session had started `git merge upstream/master` when upstream was at
`687f282e86` (2026-10-17, `dsh-0.2.1-rc.2`) and left it uncommitted with 21
unresolved conflicts (all `.github/workflows/*`). It was finished as its own
merge commit `a9cd506a27`, and then the rest of upstream was merged on top
(`upstream/master` = `4b399c39a6`, 2026-11-22, `dsh-0.2.3-alpha.2`, 6577 more
commits). Two merges rather than one so each conflict set stays attributable.

### Merge 1 (`a9cd506a27`, through `687f282e86`)

- **`.github/workflows/*` (21 conflicts):** resolved by the standing policy
  above — took upstream's file (`git show :3:<path>`) and re-commented every
  line (`# ` prefix, bare `#` on blank lines), never diffed against HEAD's
  stale commented copy. `e2b-e2e.yml` was a modify/delete conflict (upstream
  deleted it); accepted the deletion — our copy was fully commented anyway.
- **Five new upstream workflows arrived active** (non-conflicting adds):
  `build-exe-for-ssh-helper`, `desktop-publish`, `macos-package`,
  `publish-ssh-helper`, `windows-package`. Same trap as the 2026-09-13 sync
  (`745ab1a614`): clean additions bypass the conflict-driven policy and land
  live. Commented out before committing.
- **Three `README.i18n.yaml` records** (root, `packages/interaction`,
  `packages/mcp/mcp-client`) merged "cleanly" but kept our old blob-hash
  format while upstream moved to per-section hashes, so the
  `translation pairing` pre-commit hook failed (`malformed consistency
  record`). Re-recorded with `verify-translation-pairing --write`.

### Merge 2 (through `4b399c39a6`)

- **Workflows again:** 26 conflicts plus 10 new active files (`ci-python`,
  `ci-windows`, `cua-helper-package-{macos,windows}`, `desktop-rollout`,
  `macos-intel-package`, `pr-check-after-approve`,
  `pr-check-on-{base,head}-branch`, `stale-pull-requests`). Rather than only
  fixing the conflicted ones, **re-derived every file under
  `.github/workflows/` from upstream and commented it** (35 files), then
  checked that no file contains an uncommented line. This is the safer
  default for future syncs: it also catches auto-merged files that only
  looked clean.
- **`packages/bundle/web-app/package.json` + `cordis.patch.yml`:** kept both
  sides. Ours: `ui-legal-skills` / `dsh-legal-skills-tools`. Upstream's new
  `ui-agent-team`, `mcp-account`, `mcp-manager`. Upstream's removal of
  `ui-deepseek-model-label-1017` was accepted.
- **`packages/interaction/README.md` / `README.zh.md`:** both catalog rows
  kept (`legal-skills-tools/` ours, `action-cards/` upstream's); i18n record
  re-recorded from upstream's file via `--write`.
- **`pnpm-lock.yaml`:** took upstream's, then `pnpm install --lockfile-only`
  to re-add our workspace packages (diff vs upstream's lock is ~140 lines:
  our packages plus an in-range version bump). Re-staged after the install,
  per the earlier lockfile lesson.

### Fork-local code broken by upstream API drift (no textual conflict)

None of these showed up as merge conflicts; they surfaced only from building
and typechecking after the merge. All three are in fork-local legal-skills
packages, which upstream does not know about:

1. `packages/interaction/legal-skills-tools/src/legal-intake.ts` called
   `AgentRegistry.roots()`, which upstream removed. Upstream's equivalent
   (`user-questions` `assertLiveRoot`) now rejects delegated callers with
   `agent.session.header.origin === 'subagent'`; ours now does the same.
   Keep this check in lockstep with `packages/interaction/user-questions`.
2. `packages/client/ui-legal-skills/tsdown.config.ts` passed the package
   name to `clientBundle`; it now requires the package directory
   (`import.meta.dirname`). Host bundle failed with `tsdown: cannot read
   ...package.json; pass the package directory`.
3. `packages/client/ui-legal-skills/tsconfig.json` referenced
   `../locale` and `../ui-conversation` directly; they now must be
   `.../tsconfig.client.json` (`TS6306 ... must have composite: true`).

**Standing guidance:** after every sync, build and typecheck the fork-local
packages (`legal-skills-tools`, `ui-legal-skills`, `dsh-plugins/*`) against
a freshly merged upstream, and model their config on a current upstream
sibling (`ui-agent-team` is a good reference for client packages).

### Verified

- `build:lib:host` passes; `typecheck:contracts-ready` (client project
  references) clean.
- `vitest run` on Node 26.13.1: 91 files / 1498 tests passed (1 skipped)
  across `packages/interaction`, `packages/mcp/mcp-client`,
  `packages/client/ui-legal-skills`, `packages/client/ui-agent-team`,
  `packages/bundle/web-app`, `packages/core/agent`. An earlier attempt on
  Node 22.23.2 could not start vitest at all (the repo requires
  `^24.22.3 || >=26.13.1`), even on untouched upstream packages, so that
  was environmental, not from this merge. Node 25+ no longer bundles
  corepack, so the `pnpm` shim breaks after upgrading; run tools via
  `node_modules/.bin/*` or reinstall pnpm.
- Not run: the full repo-wide suite and `scripts/*.spec.ts` (several of
  those already fail by design because the workflow YAMLs are commented
  out, see `745ab1a614`).

## 2026-12-05 sync with upstream: 1887 commits, same CI-policy conflicts, fork-local UI package broken by React 19 / client-API drift

Branch `sync/upstream-2026-12-05`. Merge commit `bc30531f6f` (`upstream/master`
= `da0d984253`, `dsh-v0.2.3-alpha.4`, 1887 commits past the previous sync's
`4b399c39a6`), plus fix commit `cb37808d0f`. Before this sync, the previous
sync branch was fast-forwarded into `master` and deleted (`001ff6fa9e`), and
the long-uncommitted `.agents/skills/patent-{audit,examine,workaround}` skills
were finally committed (`2807457aac`), so item 5 of "Conflict-resolution
guidance" above is no longer "uncommitted WIP". `.dsh-team-channel/` (local
SQLite message store) is now gitignored (`891af93f03`). Not yet merged into
`master` or pushed when this entry was first written; on 2026-12-06 it was
fast-forwarded into `master` (`92fc4b448a`), the branch was deleted, and
`master` was pushed to `origin`.

### Conflicts (39) and how they were resolved

- **`.github/workflows/*` (35 conflicts):** standing policy again. Re-derived
  **all 38** files from upstream (`git show upstream/master:<path>`) and
  commented every line, then confirmed no file has an uncommitted-out line
  (`grep -rnv '^#' .github/workflows` is empty). No upstream workflow was
  deleted this time.
- **`.gitignore`:** kept both sides (our `/.dsh-team-channel/`, upstream's
  heap-snapshot / `report.*.json` ignores).
- **`AGENTS.md`:** took upstream's new "Coding standards" section and kept the
  fork's LLM-seam / multimodal / vision-plugin / skill-discovery paragraphs
  after it (they now sit under that heading, since upstream's old anchor
  section was restructured; re-home them if a dedicated heading is added).
- **`apps/web/package.json`, `benchmarks/package.json`:** took upstream's
  `react`/`react-dom` `^19.3.1` and `@jridgewell/trace-mapping`. **Kept the
  fork's `playwright ^1.65.0`** (also already in
  `packages/experimental/inspector`): that version never existed in upstream's
  history, so it is a fork-side bump, and taking upstream's `^1.49.0` in just
  two of the three files would have left them inconsistent. Revisit if it
  causes friction; it is not recorded elsewhere as a deliberate security fix.
- **`pnpm-lock.yaml`:** took upstream's, then `pnpm install --lockfile-only`;
  diff vs upstream's lock is only our two legal-skills importers plus the
  playwright bump. Re-staged after the later `ui-legal-skills` change.
- Fork wiring verified intact after the merge: `legal-skills-tools` rows in
  `packages/bundle/web-app/presets/{standard,cordis,ptc}.patch.yml`,
  `ui-legal-skills` in `packages/bundle/web-app/{cordis.patch.yml,package.json}`,
  the `legal-intake/request` allowlist entry and both type-only imports in
  `packages/api/remotes`, and the `packages/interaction/README.md` row.
  **Correction to guidance item 5:** the preset composition no longer lives in
  `packages/preset/agent-presets/presets/*/agent.cordis.yml` (upstream deleted
  those); it moved to `packages/bundle/web-app/presets/*.patch.yml`, which
  already carried our rows. A stale pre-sync stash that still edited the old
  paths was judged fully redundant and dropped.

### Process lessons from committing the merge

- **`pi-ai provider metadata` pre-commit hook failed** ("Provider metadata is
  stale") because `provider-data.generated.ts` is generated from the
  *installed* `@earendil-works/pi-ai`, and `node_modules` was still from
  before the merge. Fix: `pnpm install --frozen-lockfile` first, then
  `node packages/llm/llm-pi-ai/scripts/gen-provider-data.ts`; after the
  install the staged file already matched. **Standing guidance:** install
  from the merged lockfile *before* the first commit attempt. Hooks on a merge
  this size take ~5 minutes (translation-pairing ~100 s, lint ~140 s), so run
  the commit in the background and don't touch the tree while it runs.

### Fork-local code broken by upstream drift (no textual conflict)

All in `packages/client/ui-legal-skills`, found by `typecheck:contracts-ready`
and the lint hook, fixed in `cb37808d0f`:

1. **`tsconfig.json`** referenced `../ui-tool`; it now must be
   `../ui-tool/tsconfig.client.json` (`TS6306`), the same class as the
   previous sync's `locale`/`ui-conversation` fix. Check every sibling
   reference when one fails.
2. **Client library imports moved to a `/client` subpath.**
   `@deepseek-ai/dsh-client-ui-slots` and `...-ui-primitives` roots now
   resolve to an untyped `src/index.js` (`TS7016`); types live at
   `.../client`. Updated the imports in `IntakeFormView`, `StageReportView`,
   `GateApprovalPanel`, and `contract/slots.ts`, including the
   `declare module` for the `LocaleNamespaceMap` augmentation (which fixed the
   `'legal-skills'` namespace errors). Model on `ui-agent-team`.
3. **React 19.** Upstream moved every client package to `react ^19.3.1` and
   dropped per-package `@types/react`; our `@types/react ~18.3.1` +
   `react ^18.2.0` made `Button` fail as a JSX component (`TS2786`, `bigint`
   not assignable to `ReactNode`). Now `react ^19.3.1`, no `@types/react`.
4. **New lint rule `react-perf/jsx-no-new-function-as-prop`** flagged two
   inline handlers in `IntakeFormView.tsx` (`submit`, and the `FieldInput`
   `onChange`). `setField`/`submit` are now `useCallback`, and `FieldInput`
   takes `onChange(key, value)`.

### Verified

- `build:lib:host` passes; `typecheck:contracts-ready` clean (after fixes
  above); `oxlint` via `scripts/run-oxlint.ts` clean on `ui-legal-skills`.
- `vitest run` on Node 26.13.1: 102 files / 1744 tests passed (1 skipped)
  across `packages/mcp/mcp-client`, `packages/web/{web-fetch-http,tool-web}`,
  `packages/client/{connection,ui-legal-skills,ui-agent-team}`,
  `packages/api/remotes`, `packages/interaction/legal-skills-tools`,
  `packages/bundle/web-app`, `packages/core/agent`; plus all of
  `packages/interaction` (18 files / 286 tests). Standalone
  `dsh-plugins/knowledge-hub` 118/118 and `dsh-plugins/mcp-server` 37/37
  (1 skipped) from their own directories. `ui-legal-skills` has no test files
  of its own.
- Not run: the full repo-wide suite, `scripts/*.spec.ts` (several fail by
  design while the workflow YAMLs are commented out), and the other
  `dsh-plugins/*` (`team-channel`, `social-capture`, `flight-search`, ...).

## 2026-12-07 new fork-local plugin: dsh-plugins/video-explainer (uncommitted)

Phase 3 adapter for the owner's video_explainer repo (read only there). Three
meta-tools instead of 138, runner CLI called directly (the MCP `approved`
argument would let a model approve itself), approval inside the tool body,
long jobs via `ctx.jobs`, `guard.py` run as a synchronous `ctx.tools.guard`
that fails closed, skills exposed through a provider with kebab-case aliases.

- Booted keyless in throwaway profiles; both rows were first disabled by
  dsh's version gate, fixed with `engines.dsh` (no exemption granted).
- Stale peer ranges: every other `dsh-plugins/*` still pins
  `@deepseek-ai/dsh-* ^0.1.0-rc.x` and has no `engines.dsh`, so the same gate
  would disable them on this runtime. Not changed here.
- Not verified: a model-driven `ve_run`, a live guard denial inside a running
  dsh, process-tree kill on Windows. Details in the plugin's `PLAN.md`.
