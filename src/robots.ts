/**
 * Minimal robots.txt check for the homepage fetch of each analysed site.
 * Applies the group for our user agent if present, else `*`. Longest matching rule wins;
 * Allow wins ties. Supports `*` and `$` wildcards.
 */
export function isAllowed(robotsTxt: string, path: string, agent = 'tech-stack-actor'): boolean {
    const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; pattern: string }> }> = [];
    let current: (typeof groups)[number] | null = null;
    let lastWasAgent = false;
    for (const raw of robotsTxt.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
        if (!m) continue;
        const key = m[1]!.toLowerCase();
        const value = m[2]!.trim();
        if (key === 'user-agent') {
            if (!current || !lastWasAgent) {
                current = { agents: [], rules: [] };
                groups.push(current);
            }
            current.agents.push(value.toLowerCase());
            lastWasAgent = true;
        } else {
            lastWasAgent = false;
            if (!current) continue;
            if (key === 'allow' || key === 'disallow') {
                if (key === 'disallow' && value === '') continue;
                current.rules.push({ allow: key === 'allow', pattern: value });
            }
        }
    }
    const a = agent.toLowerCase();
    const group =
        groups.find((g) => g.agents.some((x) => x !== '*' && a.includes(x))) ?? groups.find((g) => g.agents.includes('*'));
    if (!group) return true;
    let best: { allow: boolean; len: number } | null = null;
    for (const r of group.rules) {
        if (!matches(r.pattern, path)) continue;
        const len = r.pattern.length;
        if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
    }
    return best ? best.allow : true;
}

function matches(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const body = (anchored ? pattern.slice(0, -1) : pattern)
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
    return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
}
