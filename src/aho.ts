/** Aho–Corasick automaton: finds which of many literals occur in a text in one pass. */
export class LiteralSet {
    private readonly goto: Array<Map<number, number>> = [new Map()];
    private readonly fail: number[] = [0];
    private readonly out: number[][] = [[]];
    readonly literals: string[];

    constructor(literals: Iterable<string>) {
        this.literals = [...new Set(literals)];
        this.literals.forEach((lit, idx) => {
            let s = 0;
            for (let i = 0; i < lit.length; i++) {
                const c = lit.charCodeAt(i);
                let n = this.goto[s]!.get(c);
                if (n === undefined) {
                    n = this.goto.length;
                    this.goto.push(new Map());
                    this.fail.push(0);
                    this.out.push([]);
                    this.goto[s]!.set(c, n);
                }
                s = n;
            }
            this.out[s]!.push(idx);
        });
        const queue: number[] = [];
        for (const n of this.goto[0]!.values()) queue.push(n);
        for (let qi = 0; qi < queue.length; qi++) {
            const r = queue[qi]!;
            for (const [c, u] of this.goto[r]!) {
                queue.push(u);
                let f = this.fail[r]!;
                while (f !== 0 && !this.goto[f]!.has(c)) f = this.fail[f]!;
                const g = this.goto[f]!.get(c);
                this.fail[u] = g !== undefined && g !== u ? g : 0;
                const fo = this.out[this.fail[u]!]!;
                if (fo.length) this.out[u] = this.out[u]!.concat(fo);
            }
        }
    }

    /** `text` must already be lower-case (literals are). */
    present(text: string): Set<string> {
        const found = new Set<string>();
        let s = 0;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            for (;;) {
                const n = this.goto[s]!.get(c);
                if (n !== undefined) {
                    s = n;
                    break;
                }
                if (s === 0) break;
                s = this.fail[s]!;
            }
            const o = this.out[s]!;
            for (let k = 0; k < o.length; k++) found.add(this.literals[o[k]!]!);
        }
        return found;
    }
}
