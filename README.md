# CivicTracker

CivicTracker collects recent legislative activity and genuinely scheduled public
meetings from official sources.

Live sources in this version:

- Washington State Legislature
- Seattle City Council
- King County Council
- Congress.gov (requires a free API key)

Smaller Washington jurisdictions are linked in the source directory. They are
not labeled as live until a dependable public feed is connected.

## Deploy to Netlify

This project uses one Netlify Function, so use a Git-based Netlify deploy or the
Netlify CLI. A plain drag-and-drop static deploy will show the app but cannot run
the live data function.

1. Put this folder in a GitHub repository.
2. In Netlify, choose **Add new site → Import an existing project**.
3. Select the repository. No build command is needed.
4. Publish the site.

For federal bills:

1. Request a free key at <https://api.congress.gov/sign-up/>.
2. In Netlify, open **Project configuration → Environment variables**.
3. Add `CONGRESS_API_KEY`.
4. Redeploy.

Washington, Seattle, and King County work without API keys.

## Use locally

Opening `index.html` directly shows the interface, official-source directory,
saved-item tools, and a clear notice that live feeds require Netlify.

For full local testing with Netlify CLI:

```sh
netlify dev
```

Then open the local URL Netlify prints.

## Saving and backups

Saved items and filter preferences stay in this browser using `localStorage`.
Use **Export backup** and **Import backup** to move them. No account or database
is involved.

## Accuracy boundary

CivicTracker displays official source text and dates. It does not claim that
every government action is present, and it does not treat a proposal as enacted
law. Always open the official record before relying on an item.
