---
name: web-artifacts-builder
description: Default workflow for creating Web artifacts, including interactive single-file HTML and complex React, Tailwind CSS and shadcn/ui artifacts. Use when a person asks for a web artifact or interactive HTML deliverable.
license: Complete terms in LICENSE.txt
---

# Web Artifacts Builder

Modified from Anthropic's web-artifacts-builder (Apache-2.0), revision 1780c5e5a552fd4d1c9d6a7b0cab26b0c2bef064; scripts and license are included alongside this file.

Use this skill by default for Web artifacts. A project website is not automatically an artifact: follow the person's requested destination. For a simple artifact, write self-contained HTML directly; use the React builder below when complexity warrants it. The preview runs scripts in an isolated frame with no network access or form submission, so bundle dependencies and assets locally, and do not rely on remote APIs, fonts or CDNs. Keep the preview's security policy intact.

The shared artifact store expects a Web artifact with `index.html`. Publish the generated `bundle.html` with `artifact_import_web` using its absolute `source_path` and a `title`; the tool stores it as `index.html`. For updates supply the artifact `id` and the current `expected_revision`; importing an update replaces all existing artifact files. Do not paste a large generated bundle into model context or write directly into the store. If no import operation is available, report the limitation rather than claiming the artifact is published. Preserve the editable source project when useful.

Test the generated artifact and its important interactions in the available preview or an isolated browser; report any checks that could not be performed. Be mindful that the scripts install dependencies, and the bundling script deletes `dist` and `bundle.html` in its current directory: run it only in the generated project after checking those paths.

To build complex frontend artifacts, follow these steps:
1. Initialize the frontend repo using `scripts/init-artifact.sh`
2. Develop your artifact by editing the generated code
3. Bundle all code into a single HTML file using `scripts/bundle-artifact.sh`
4. Display artifact to user
5. Test the artifact and its important interactions

**Stack**: React 18 + TypeScript + Vite + Parcel (bundling) + Tailwind CSS + shadcn/ui

## Design & Style Guidelines

VERY IMPORTANT: To avoid what is often referred to as "AI slop", avoid using excessive centered layouts, purple gradients, uniform rounded corners, and Inter font.

## Quick Start

### Step 1: Initialize Project

Run the initialization script to create a new React project:
```bash
bash scripts/init-artifact.sh <project-name>
cd <project-name>
```

This creates a fully configured project with:
- ✅ React + TypeScript (via Vite)
- ✅ Tailwind CSS 3.4.1 with shadcn/ui theming system
- ✅ Path aliases (`@/`) configured
- ✅ 40+ shadcn/ui components pre-installed
- ✅ All Radix UI dependencies included
- ✅ Parcel configured for bundling (via .parcelrc)
- ✅ Node 18+ compatibility (auto-detects and pins Vite version)

### Step 2: Develop Your Artifact

To build the artifact, edit the generated files. See **Common Development Tasks** below for guidance.

### Step 3: Bundle to Single HTML File

To bundle the React app into a single HTML artifact:
```bash
bash scripts/bundle-artifact.sh
```

This creates `bundle.html` with JavaScript, CSS, and dependencies inlined. Publish it to the shared Web artifact store as `index.html`, and verify that all required assets are local.

**Requirements**: Your project must have an `index.html` in the root directory.

**What the script does**:
- Installs bundling dependencies (parcel, @parcel/config-default, parcel-resolver-tspaths, html-inline)
- Creates `.parcelrc` config with path alias support
- Builds with Parcel (no source maps)
- Inlines all assets into single HTML using html-inline

### Step 4: Share Artifact with User

Publish the bundle to the shared artifact store and provide the resulting artifact to the person. A working-folder file or a chat link alone is not a Web artifact.

### Step 5: Test the Artifact

Use available tools, including the artifact preview or an isolated browser, to verify rendering and important interactions. State any testing limits.

## Reference

- **shadcn/ui components**: https://ui.shadcn.com/docs/components