/**
 * Injected at build time from Vercel (vite.config.js). Empty on stale local dev builds.
 */
export const BUILD_INFO = {
    commitShort: import.meta.env.VITE_BUILD_COMMIT || 'local',
    commitFull: import.meta.env.VITE_BUILD_COMMIT_FULL || '',
    branch: import.meta.env.VITE_BUILD_BRANCH || '',
    builtAtIso: import.meta.env.VITE_BUILD_TIME || '',
    vercelEnv: import.meta.env.VITE_VERCEL_ENV || '',
    deploymentId: import.meta.env.VITE_DEPLOYMENT_ID || '',
};

const GITHUB_REPO = 'Andre6553/bible-app';

export function formatBuildTimestamp(iso, language = 'en') {
    if (!iso) return '';
    try {
        const locale = language === 'af' ? 'af-ZA' : 'en-ZA';
        return new Date(iso).toLocaleString(locale, {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'Africa/Johannesburg',
        });
    } catch {
        return iso;
    }
}

export function getCommitUrl() {
    const sha = BUILD_INFO.commitFull || BUILD_INFO.commitShort;
    if (!sha || sha === 'local') return null;
    return `https://github.com/${GITHUB_REPO}/commit/${sha}`;
}

export function formatBuildSummary(language = 'en') {
    const { commitShort, branch, builtAtIso, vercelEnv } = BUILD_INFO;
    const when = formatBuildTimestamp(builtAtIso, language);
    const parts = [];
    if (commitShort && commitShort !== 'local') parts.push(commitShort);
    if (branch && branch !== 'local') parts.push(branch);
    if (vercelEnv && vercelEnv !== 'development') parts.push(vercelEnv);
    const meta = parts.join(' · ');
    if (meta && when) return `${meta} · ${when}`;
    if (meta) return meta;
    if (when) return when;
    return language === 'af' ? 'Plaaslike ontwikkeling' : 'Local development build';
}