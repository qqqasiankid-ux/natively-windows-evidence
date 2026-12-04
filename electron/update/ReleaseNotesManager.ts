
import { net } from "electron";

const RELEASE_NOTE_BULLET_SECTIONS = new Set(["What's New", "Improvements", "Fixes", "Technical"]);
/** ONE deadline for the whole lookup, both tag spellings included. */
const GITHUB_LOOKUP_DEADLINE_MS = 6000;

export interface ReleaseNoteSection {
    title: string;
    items: string[];
}

export interface ParsedReleaseNotes {
    version: string;
    summary: string;
    sections: ReleaseNoteSection[];
    fullBody: string; // Fallback
    url: string;
}

export class ReleaseNotesManager {
    private static instance: ReleaseNotesManager;
    public isUndetectable = false;
    private cachedNotes: ParsedReleaseNotes | null = null;
    private readonly repoOwner = "Natively-AI-assistant";
    private readonly repoName = "natively-cluely-ai-assistant";

    private constructor() { }

    public static getInstance(): ReleaseNotesManager {
        if (!ReleaseNotesManager.instance) {
            ReleaseNotesManager.instance = new ReleaseNotesManager();
        }
        return ReleaseNotesManager.instance;
    }

    public async fetchReleaseNotes(version: string, forceRefresh = false): Promise<ParsedReleaseNotes | null> {
        if (this.isUndetectable) return null;
        if (!forceRefresh && this.cachedNotes && this.cachedNotes.version === version) {
            console.log("[ReleaseNotesManager] Returning cached release notes for", version);
            return this.cachedNotes;
        }

        console.log(`[ReleaseNotesManager] Fetching release notes for ${version}...`);

        try {
            // Tags are published as both "v2.8.8" and "V2.8.8", and the tags
            // endpoint is case-sensitive: ask for both at once under one shared
            // deadline; the first answer wins and cancels the other.
            const lookup = new AbortController();
            const deadline = setTimeout(() => lookup.abort(), GITHUB_LOOKUP_DEADLINE_MS);
            let response: string | null;
            try {
                response = await new Promise<string | null>((resolve) => {
                    const requests = this.buildReleaseUrls(version).map((url) => this.makeRequest(url, lookup.signal));
                    let pending = requests.length;
                    for (const request of requests) {
                        request.catch(() => null).then((body) => { // a throwing net.request counts as "no answer"; nothing may go unhandled
                            if (body) resolve(body);
                            else if (--pending === 0) resolve(null);
                        });
                    }
                });
            } finally {
                clearTimeout(deadline);
                lookup.abort(); // the loser, or nothing left to cancel
            }

            if (!response) {
                console.warn("[ReleaseNotesManager] Failed to fetch release notes from API.");
                return null;
            }

            const data = JSON.parse(response);
            const body = data.body || "";
            const htmlUrl = data.html_url || "";
            const tagName = data.tag_name || version; // Use tag_name from API if available

            const parsed = this.parseReleaseNotes(body, tagName, htmlUrl);
            this.cachedNotes = parsed;
            return parsed;

        } catch (error) {
            console.error("[ReleaseNotesManager] Error fetching release notes:", error);
            return null;
        }
    }

    private buildReleaseUrls(version: string): string[] {
        const base = `https://api.github.com/repos/${this.repoOwner}/${this.repoName}/releases`;
        if (version === 'latest') return [`${base}/latest`];

        const bare = version.trim().replace(/^v/i, '');
        return [`${base}/tags/v${bare}`, `${base}/tags/V${bare}`];
    }

    private parseReleaseNotes(body: string, version: string, url: string): ParsedReleaseNotes {
        console.log(`[ReleaseNotesManager] Parsing body for ${version}. Length: ${body.length}`);

        const sections: ReleaseNoteSection[] = [];
        let summary = "";

        // Authoring notes in the release template are HTML comments: GitHub hides
        // them, and so must the card (a "- " line inside one is not a bullet).
        const normalizedBody = body.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
        const headingMatches = [...normalizedBody.matchAll(/^#{2,3}\s+(.+)$/gm)];

        for (let i = 0; i < headingMatches.length; i++) {
            const match = headingMatches[i];
            const nextMatch = headingMatches[i + 1];
            const title = this.normalizeHeadingTitle(match[1]);
            if (!title) continue;

            const contentStart = (match.index ?? 0) + match[0].length;
            const contentEnd = nextMatch?.index ?? normalizedBody.length;
            const content = normalizedBody.slice(contentStart, contentEnd).trim();
            const contentLines = content.split('\n');

            if (title === 'Summary') {
                summary = content.replace(/\n/g, ' ').trim();
                console.log(`[ReleaseNotesManager] Found Summary: "${summary.substring(0, 50)}..."`);
                continue;
            }

            if (!RELEASE_NOTE_BULLET_SECTIONS.has(title)) continue;

            const items = contentLines
                .map((line) => line.trim())
                .filter((line) => line.startsWith('- ') || line.startsWith('* '))
                .map((line) => line.substring(2).trim())
                .filter(Boolean);

            if (items.length > 0) {
                sections.push({ title, items });
                console.log(`[ReleaseNotesManager] Found Section: "${title}" (${items.length} items)`);
            } else {
                console.warn(`[ReleaseNotesManager] Section "${title}" found but no valid bullet points extracted.`);
            }
        }

        return {
            version,
            summary,
            sections,
            fullBody: body,
            url
        };
    }

    private normalizeHeadingTitle(rawTitle: string): string | null {
        const normalized = rawTitle
            .replace(/^\s*[^\p{L}\p{N}'’]+/u, '')
            .replace(/[*_`#]/g, '')
            .replace(/[’]/g, "'")
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();

        if (!normalized) return null;
        if (normalized === 'summary') return 'Summary';
        if (normalized.includes("what's new") || normalized.includes('whats new')) return "What's New";
        if (normalized.includes('technical')) return 'Technical';
        if (normalized.includes('improvement')) return 'Improvements';
        if (normalized.includes('fix')) return 'Fixes';
        return null;
    }

    private makeRequest(url: string, signal: AbortSignal): Promise<string | null> {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value: string | null) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            };

            const request = net.request(url);
            const onAbort = () => {
                if (!settled) console.warn(`[ReleaseNotesManager] Request cancelled (deadline or answered elsewhere) for ${url}`);
                request.abort();
                finish(null);
            };
            if (signal.aborted) return onAbort();
            signal.addEventListener('abort', onAbort, { once: true });

            request.on('response', (response) => {
                if (response.statusCode !== 200) {
                    console.warn(`[ReleaseNotesManager] HTTP ${response.statusCode} for ${url}`);
                    finish(null);
                    return;
                }

                let responseBody = '';
                response.on('data', (chunk) => {
                    responseBody += chunk.toString();
                });

                response.on('end', () => {
                    finish(responseBody);
                });

                response.on('error', (err) => {
                    console.error("[ReleaseNotesManager] Stream error:", err);
                    finish(null);
                });
            });

            request.on('error', (err) => {
                if (!settled) {
                    console.error("[ReleaseNotesManager] Request error:", err);
                }
                finish(null);
            });

            request.end();
        });
    }

    public getCachedNotes(): ParsedReleaseNotes | null {
        return this.cachedNotes;
    }
}
