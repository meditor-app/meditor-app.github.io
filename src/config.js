// Where "Sign in with GitHub" goes. Fill these in after registering the GitHub App and
// deploying the relay (README → "Setting up Sign in with GitHub"); while they are empty the
// page offers only personal access tokens.
export const RELAYS = {
  site: 'https://meditor-auth.ondra-lengal.workers.dev',
  dev: 'https://meditor-auth-dev.ondra-lengal.workers.dev',
};

export const GITHUB_APP = {
  // the app's "Client ID" (public)
  clientId: 'Iv23liYmOPookZ1BEEfi',
  // the app's URL name: github.com/apps/<slug>
  slug: 'markdown-github-editor',
  // the deployed worker/relay.js, e.g. https://meditor-auth.<account>.workers.dev: the
  // site's, or, served from a checkout on localhost:8000, the dev relay's (see relayFor)
  relay: relayFor(globalThis.location?.origin),
};

/**
 * The relay for a page at `origin`. The site's relay serves only the site; a copy served
 * from a checkout at http://localhost:8000 signs in through the second one, deployed with
 * `wrangler deploy --env dev` (worker/wrangler.toml), which serves only that.
 */
export function relayFor(origin) {
  return origin === 'http://localhost:8000' ? RELAYS.dev : RELAYS.site;
}

// meditor's own repository: the diagnostics (from the status bar) link the commit the site was deployed from there
export const SOURCE_REPO = 'meditor-app/meditor-app.github.io';

/**
 * The status bar's label of the deployed version, from what pages.yml stamped into the page
 * (`sha`: the commit, `date`: its day, YYYY-MM-DD). Unstamped (served from a checkout, or a
 * placeholder left), it is a development build, linked nowhere.
 * @returns {{text: string, title: string, href: string|null}}
 */
export function buildLabel(sha, date) {
  if (!/^[0-9a-f]{40}$/.test(sha || '')) {
    return { text: 'dev build', title: 'meditor served from a checkout, not deployed from a commit', href: null };
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : '';
  return {
    text: day ? `${sha.slice(0, 7)} · ${day}` : sha.slice(0, 7),
    title: `meditor as deployed from commit ${sha}${day ? ` of ${day}` : ''}`,
    href: `https://github.com/${SOURCE_REPO}/commit/${sha}`,
  };
}
