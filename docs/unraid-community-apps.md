---
title: Unraid Community Apps
description: How NovaCortex is distributed through Unraid Community Applications, and the checklist for submitting or re-validating the repository
---

# Unraid Community Apps

Community Applications (CA) is how Unraid users discover software. This page covers what
NovaCortex ships for CA and the checklist for submitting the repository at
<https://ca.unraid.net/submit/new>.

For the user-facing install instructions see [`templates/unraid/README.md`](../templates/unraid/README.md).

## What we ship, and why

NovaCortex is one container: the REST API, the MCP endpoint, the Web UI and the embedded
database run in one process, on one port, with one data folder. A CA *Docker template*
installs exactly one container, so one template describes the whole product, and every
setting is a `<Config>` field in the Unraid UI.

| Artifact | Purpose |
|---|---|
| `ca_profile.xml` (repo root) | Repository overview, icon and support links shown on the maintainer profile. Required by CA; submission cannot be finalised without a non-empty `<Profile>`. |
| `icon.svg` (repo root) | Repository icon referenced by `ca_profile.xml` and by the template. |
| `templates/unraid/novacortex.xml` | The template of the one container. |
| `templates/unraid/README.md` | Install guide for Unraid users. |

There is no Compose file for Unraid. `docker-compose.yml` at the repository root is the
only Compose file, and the template describes the same container.

### What the template has to get right

- **Port.** The container listens on 3001. The template has one port field; `<WebUI>`
  follows the host port the user sets.
- **Data path.** `/data` in the container, `/mnt/user/appdata/novacortex` by default. It
  holds the database, the generated secrets and the admin token.
- **Owner of the data folder.** The image runs as uid 10001, not as root. The server
  checks at startup that the data directory belongs to the process user and is not
  group-writable or world-writable, and stops when it does not. Docker creates a missing
  bind-mount folder as root, so the `<Overview>` tells the user to create the folder and
  `chown` it to 10001 before the first start. Do not "fix" this with
  `<ExtraParams>--user 0:0</ExtraParams>`: the image is built to run without root.
- **No secrets to type.** The first start generates the secrets and the admin token. The
  admin token field is optional and masked.

## Facts worth knowing before you touch the template

- **Image.** `.github/workflows/release.yml` publishes `ghcr.io/nova-cognitive-systems/novacortex`
  on every `v*` tag, as `{version}`, `{major}.{minor}` and `latest`. The first tag of the
  one-container layout creates the package; until then `<Repository>` does not resolve,
  and CA's scan will say so. Submit after that release.
- **The image is amd64-only** (the web build is impractically slow under QEMU arm64).
  Unraid is x86_64-only, so this does not affect Unraid users.
- **The template follows `latest`.** A release needs no template change.
- **`scripts/sync-unraid-templates.sh --check` runs in CI.** It fails when the template
  and `docker-compose.yml` disagree on the container port or the data path, when the
  template installs another image than the release workflow publishes, or when
  `templates/unraid/` holds a second template or a Compose file.
- **Not yet run on an Unraid server.** The template was written against the image and
  the Compose file. Install it once on a real server before submitting.

## Submission checklist

CA requirements, each mapped to the thing in this repository that satisfies it. Re-check these
whenever the template changes.

- [x] **Repository is public and active** — <https://github.com/Nova-Cognitive-Systems/novacortex>,
      not archived or disabled.
- [x] **OSI-approved licence at the repository root** — `LICENSE` (Apache-2.0). This covers the
      repository contents; container image licensing is assessed separately.
- [x] **`ca_profile.xml` at the repository root with a non-empty `<Profile>`** — describes the
      repository, links the icon, and sets `WebPage` = <https://novacortex.dev>. There is no
      `<Discord>`, because there is no NovaCortex Discord. `<Forum>` — documented as "forum
      thread **or support landing page**" — holds the GitHub Issues URL, since there is no
      Unraid forum thread yet; if one is ever created, point `<Forum>` at it and move the
      Issues link into the `<Profile>` text.
- [x] **Repository icon that is not the starter placeholder** — `icon.svg`, the NovaCortex mark
      in the product's own palette (`#0a0e17` ground, `#00f0ff` cyan, `#ff2d95` accent).
- [x] **Valid Docker template XML** — `templates/unraid/novacortex.xml`, with `Name`,
      `Repository`, `Registry`, `Network`, `Support`, `Project`, `Overview`, `Description`,
      `Category`, `Icon`, `TemplateURL` and `WebUI`.
- [x] **Settings are `<Config>` fields, not documentation** — the appdata path, the host port
      and every optional setting are editable fields in the Unraid UI.
- [x] **The template has a `TemplateURL`** pointing at the raw GitHub URL of that exact file
      on `main`. It 404s until the branch is merged — verify it after merge.
- [x] **CA-valid categories** — `AI:Tools Tools:Utilities`. Both paths exist in
      <https://ca.unraid.net/api/categories>; the parser normalises the string into a
      `CategoryList`.
- [ ] **`<Repository>` resolves** — open until the first release of the one-container
      layout has published the image (see above).
- [ ] **Installed once on an Unraid server** — open.

### Verifying before you click Submit

```bash
# 1. XML is well-formed
python3 -c "import xml.dom.minidom,sys; [xml.dom.minidom.parse(f) for f in sys.argv[1:]]" \
  ca_profile.xml templates/unraid/*.xml

# 2. Template, Compose file and release workflow agree
./scripts/sync-unraid-templates.sh --check

# 3. Every URL in the template resolves (run after merging to main)
grep -ho 'https://[^<[:space:]"]*' ca_profile.xml templates/unraid/*.xml | sort -u \
  | while read -r u; do printf '%s %s\n' "$(curl -s -o /dev/null -w '%{http_code}' -L "$u")" "$u"; done

# 4. The image exists on GHCR (anonymous pull, no docker needed; run after the release)
img=novacortex
tok=$(curl -s "https://ghcr.io/token?scope=repository:nova-cognitive-systems/$img:pull&service=ghcr.io" \
      | sed 's/.*"token":"\([^"]*\)".*/\1/')
curl -s -o /dev/null -w "$img %{http_code}\n" -H "Authorization: Bearer $tok" \
  -H "Accept: application/vnd.oci.image.index.v1+json" \
  "https://ghcr.io/v2/nova-cognitive-systems/$img/manifests/latest"
```

### Then, in the submission flow

1. Sign in at <https://ca.unraid.net/submit/new> with GitHub OAuth (the submitter must have
   access to the repository).
2. Enter the repository URL and run **Validate**.
3. Run **Scan**. It resolves `TemplateURL`, `Repository`, `Icon` and the `ca_profile.xml`
   profile, so all of them must already be live on `main`.
4. Fix anything the scan reports, push, and re-run Validate + Scan.
5. Submit for review. Docker submissions are reviewed by CA moderators.
