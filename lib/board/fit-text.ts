/** Pick the largest size whose wrapped lines fit. The browser supplies the real font metrics. */
export function fitText(text: string, width: number, height: number, measure: (text: string, size: number) => number) {
    for (let size = 23; size >= 10; size--) {
        let lines = 0;
        for (const paragraph of text.split('\n')) {
            let line = '';
            lines++;
            for (const word of paragraph.split(/\s+/).filter(Boolean)) {
                const next = line ? `${line} ${word}` : word;
                if (measure(next, size) <= width) { line = next; continue; }
                if (line) { lines++; line = ''; }
                if (measure(word, size) <= width) { line = word; continue; }
                for (const char of word) {
                    if (line && measure(line + char, size) > width) { lines++; line = ''; }
                    line += char;
                }
            }
        }
        if (lines * size * 1.28 <= height) return size;
    }
    return 10;
}
