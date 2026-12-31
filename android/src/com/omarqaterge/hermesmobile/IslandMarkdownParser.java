package com.omarqaterge.hermesmobile;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Pure-JVM Markdown parser and plain-text preview helper for the island panel's Done state and the Done notification
 * card. Zero Android imports so a plain JDK can test it directly ({@code tools/test_island_markdown.sh}).
 */
final class IslandMarkdownParser {
    private IslandMarkdownParser() {}

    static final int MAX_BLOCK_DEPTH = 4;
    static final int MAX_INLINE_DEPTH = 6;

    enum BlockKind {
        HEADING,
        PARAGRAPH,
        CODE_BLOCK,
        UNORDERED_LIST,
        ORDERED_LIST,
        BLOCKQUOTE,
        HR,
        TABLE
    }

    static final class ListItem {
        final String marker;
        final int indent;
        final String text;

        ListItem(String marker, int indent, String text) {
            this.marker = marker == null ? "" : marker;
            this.indent = Math.max(0, Math.min(2, indent));
            this.text = text == null ? "" : text;
        }
    }

    static final class Block {
        final BlockKind kind;
        final int level;
        final String text;
        final String lang;
        final List<ListItem> items;
        final List<List<String>> rows;
        final List<Block> children;

        Block(BlockKind kind, int level, String text, String lang,
              List<ListItem> items, List<List<String>> rows, List<Block> children) {
            this.kind = kind;
            this.level = level;
            this.text = text == null ? "" : text;
            this.lang = lang == null ? "" : lang;
            this.items = items == null ? Collections.emptyList() : Collections.unmodifiableList(items);
            this.rows = rows == null ? Collections.emptyList() : Collections.unmodifiableList(rows);
            this.children = children == null ? Collections.emptyList() : Collections.unmodifiableList(children);
        }

        static Block heading(int level, String text) {
            return new Block(BlockKind.HEADING, Math.max(1, Math.min(4, level)), text, "", null, null, null);
        }

        static Block paragraph(String text) {
            return new Block(BlockKind.PARAGRAPH, 0, text, "", null, null, null);
        }

        static Block codeBlock(String lang, String code) {
            return new Block(BlockKind.CODE_BLOCK, 0, code, lang, null, null, null);
        }

        static Block list(boolean ordered, List<ListItem> items) {
            return new Block(ordered ? BlockKind.ORDERED_LIST : BlockKind.UNORDERED_LIST, 0, "", "", items, null, null);
        }

        static Block blockquote(String raw, List<Block> children) {
            return new Block(BlockKind.BLOCKQUOTE, 0, raw, "", null, null, children);
        }

        static Block hr() {
            return new Block(BlockKind.HR, 0, "", "", null, null, null);
        }

        static Block table(List<List<String>> rows) {
            return new Block(BlockKind.TABLE, 0, "", "", null, rows, null);
        }
    }

    static final int STYLE_BOLD = 1;
    static final int STYLE_ITALIC = 2;
    static final int STYLE_STRIKE = 4;
    static final int STYLE_CODE = 8;
    static final int STYLE_LINK = 16;

    static final class Span {
        final String text;
        final int style;
        final String url;

        Span(String text, int style, String url) {
            this.text = text == null ? "" : text;
            this.style = style;
            this.url = url == null ? "" : url;
        }

        boolean isBold() { return (style & STYLE_BOLD) != 0; }
        boolean isItalic() { return (style & STYLE_ITALIC) != 0; }
        boolean isBoldItalic() { return (style & (STYLE_BOLD | STYLE_ITALIC)) == (STYLE_BOLD | STYLE_ITALIC); }
        boolean isStrike() { return (style & STYLE_STRIKE) != 0; }
        boolean isCode() { return (style & STYLE_CODE) != 0; }
        boolean isLink() { return (style & STYLE_LINK) != 0; }
        boolean isPlain() { return style == 0; }
    }

    // ── Block parsing ──

    static List<Block> parse(String md) {
        if (md == null || md.isEmpty()) return Collections.emptyList();
        String norm = md.replace("\r\n", "\n").replace('\r', '\n');
        return parseBlocks(norm.split("\n", -1), 0);
    }

    private static List<Block> parseBlocks(String[] lines, int depth) {
        List<Block> out = new ArrayList<>();
        int n = lines.length;
        int i = 0;
        while (i < n) {
            String line = lines[i];
            if (isBlank(line)) {
                i++;
                continue;
            }

            // 1. Fenced code block
            FenceOpen fence = matchFenceOpen(line);
            if (fence != null) {
                StringBuilder code = new StringBuilder();
                i++;
                while (i < n) {
                    if (isFenceClose(lines[i], fence.ch, fence.len)) {
                        i++;
                        break;
                    }
                    if (code.length() > 0) code.append('\n');
                    code.append(lines[i]);
                    i++;
                }
                out.add(Block.codeBlock(fence.lang, code.toString()));
                continue;
            }

            // 2. ATX Heading
            HeadingMatch hm = matchHeading(line);
            if (hm != null) {
                out.add(Block.heading(hm.level, hm.text));
                i++;
                continue;
            }

            // 3. Horizontal rule
            if (isHr(line)) {
                out.add(Block.hr());
                i++;
                continue;
            }

            // 4. Blockquote
            if (isBlockquote(line)) {
                StringBuilder inner = new StringBuilder();
                while (i < n && isBlockquote(lines[i])) {
                    if (inner.length() > 0) inner.append('\n');
                    inner.append(stripBlockquotePrefix(lines[i]));
                    i++;
                }
                String raw = inner.toString();
                List<Block> children = depth < MAX_BLOCK_DEPTH
                        ? parseBlocks(raw.split("\n", -1), depth + 1)
                        : Collections.singletonList(Block.paragraph(raw.trim()));
                out.add(Block.blockquote(raw, children));
                continue;
            }

            // 5. Pipe table (header + delimiter row)
            if (i + 1 < n && isTableHeaderAndDelimiter(line, lines[i + 1])) {
                List<String> header = splitTableRow(line);
                int cols = header.size();
                List<List<String>> rows = new ArrayList<>();
                rows.add(Collections.unmodifiableList(header));
                i += 2;
                while (i < n && isTableBodyRow(lines[i])) {
                    List<String> cells = splitTableRow(lines[i]);
                    while (cells.size() < cols) cells.add("");
                    if (cells.size() > cols) cells = new ArrayList<>(cells.subList(0, cols));
                    rows.add(Collections.unmodifiableList(cells));
                    i++;
                }
                out.add(Block.table(rows));
                continue;
            }

            // 6. Unordered or ordered list
            ListMatch lm = matchListItem(line);
            if (lm != null) {
                boolean ordered = lm.ordered;
                List<ListItem> items = new ArrayList<>();
                while (i < n) {
                    ListMatch cur = matchListItem(lines[i]);
                    if (cur != null && cur.ordered == ordered) {
                        StringBuilder itemText = new StringBuilder(cur.text);
                        int curIndent = cur.indent;
                        String curMarker = cur.marker;
                        i++;
                        while (i < n && !isBlank(lines[i])) {
                            if (matchListItem(lines[i]) != null || matchFenceOpen(lines[i]) != null
                                    || matchHeading(lines[i]) != null || isHr(lines[i]) || isBlockquote(lines[i])) {
                                break;
                            }
                            if (leadingSpaces(lines[i]) >= 2) {
                                String cont = lines[i].trim();
                                if (!cont.isEmpty()) {
                                    if (itemText.length() > 0) itemText.append(' ');
                                    itemText.append(cont);
                                }
                                i++;
                            } else {
                                break;
                            }
                        }
                        items.add(new ListItem(curMarker, curIndent, itemText.toString()));
                        // Allow a single blank line between loose items of the same list
                        if (i + 1 < n && isBlank(lines[i])) {
                            ListMatch nextItem = matchListItem(lines[i + 1]);
                            if (nextItem != null && nextItem.ordered == ordered) {
                                i++;
                                continue;
                            }
                        }
                        continue;
                    }
                    break;
                }
                out.add(Block.list(ordered, items));
                continue;
            }

            // 7. Paragraph
            StringBuilder para = new StringBuilder();
            while (i < n && !isBlank(lines[i])) {
                if (para.length() > 0 && startsNonParagraphBlock(lines, i)) break;
                if (para.length() > 0) para.append('\n');
                para.append(lines[i].trim());
                i++;
            }
            String pt = para.toString().trim();
            if (!pt.isEmpty()) out.add(Block.paragraph(pt));
        }
        return out;
    }

    private static boolean startsNonParagraphBlock(String[] lines, int i) {
        String line = lines[i];
        if (matchFenceOpen(line) != null) return true;
        if (matchHeading(line) != null) return true;
        if (isHr(line)) return true;
        if (isBlockquote(line)) return true;
        if (matchListItem(line) != null) return true;
        return i + 1 < lines.length && isTableHeaderAndDelimiter(line, lines[i + 1]);
    }

    private static boolean isBlank(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c != ' ' && c != '\t') return false;
        }
        return true;
    }

    private static int leadingSpaces(String s) {
        int i = 0;
        while (i < s.length() && s.charAt(i) == ' ') i++;
        return i;
    }

    private static final class FenceOpen {
        final char ch;
        final int len;
        final String lang;

        FenceOpen(char ch, int len, String lang) {
            this.ch = ch;
            this.len = len;
            this.lang = lang;
        }
    }

    private static FenceOpen matchFenceOpen(String line) {
        int sp = leadingSpaces(line);
        if (sp > 3 || sp >= line.length()) return null;
        char ch = line.charAt(sp);
        if (ch != '`' && ch != '~') return null;
        int j = sp;
        while (j < line.length() && line.charAt(j) == ch) j++;
        int len = j - sp;
        if (len < 3) return null;
        String rest = line.substring(j).trim();
        // CommonMark: backtick fence info strings cannot contain backticks (so ```code``` stays inline code)
        if (ch == '`' && rest.indexOf('`') >= 0) return null;
        int spIdx = rest.indexOf(' ');
        String lang = spIdx >= 0 ? rest.substring(0, spIdx) : rest;
        return new FenceOpen(ch, len, lang);
    }

    private static boolean isFenceClose(String line, char ch, int minLen) {
        int sp = leadingSpaces(line);
        if (sp > 3 || sp >= line.length()) return false;
        int j = sp;
        while (j < line.length() && line.charAt(j) == ch) j++;
        if (j - sp < minLen) return false;
        for (int k = j; k < line.length(); k++) {
            char c = line.charAt(k);
            if (c != ' ' && c != '\t') return false;
        }
        return true;
    }

    private static final class HeadingMatch {
        final int level;
        final String text;

        HeadingMatch(int level, String text) {
            this.level = level;
            this.text = text;
        }
    }

    private static HeadingMatch matchHeading(String line) {
        int sp = leadingSpaces(line);
        if (sp > 3 || sp >= line.length() || line.charAt(sp) != '#') return null;
        int j = sp;
        while (j < line.length() && line.charAt(j) == '#' && j - sp < 7) j++;
        int hashes = j - sp;
        if (hashes < 1 || hashes > 6) return null;
        if (j < line.length() && line.charAt(j) != ' ' && line.charAt(j) != '\t') return null;
        String text = line.substring(j).trim();
        // Strip optional closing ### sequence preceded by whitespace
        int end = text.length();
        while (end > 0 && text.charAt(end - 1) == '#') end--;
        if (end < text.length()) {
            if (end == 0) text = "";
            else if (text.charAt(end - 1) == ' ' || text.charAt(end - 1) == '\t') text = text.substring(0, end).trim();
        }
        if (text.isEmpty()) return null;
        return new HeadingMatch(Math.min(4, hashes), text);
    }

    private static boolean isHr(String line) {
        int sp = leadingSpaces(line);
        if (sp > 3 || sp >= line.length()) return false;
        char ch = line.charAt(sp);
        if (ch != '-' && ch != '*' && ch != '_') return false;
        int count = 0;
        for (int i = sp; i < line.length(); i++) {
            char c = line.charAt(i);
            if (c == ch) count++;
            else if (c != ' ' && c != '\t') return false;
        }
        return count >= 3;
    }

    private static boolean isBlockquote(String line) {
        int sp = leadingSpaces(line);
        return sp <= 3 && sp < line.length() && line.charAt(sp) == '>';
    }

    private static String stripBlockquotePrefix(String line) {
        int sp = leadingSpaces(line);
        int after = sp + 1;
        if (after < line.length() && line.charAt(after) == ' ') after++;
        return line.substring(after);
    }

    private static final class ListMatch {
        final boolean ordered;
        final int indent;
        final String marker;
        final String text;

        ListMatch(boolean ordered, int indent, String marker, String text) {
            this.ordered = ordered;
            this.indent = indent;
            this.marker = marker;
            this.text = text;
        }
    }

    private static ListMatch matchListItem(String line) {
        int sp = leadingSpaces(line);
        if (sp > 6 || sp >= line.length()) return null;
        char c = line.charAt(sp);
        if ((c == '-' || c == '*' || c == '+') && sp + 1 < line.length()
                && (line.charAt(sp + 1) == ' ' || line.charAt(sp + 1) == '\t')) {
            return new ListMatch(false, sp / 2, "", line.substring(sp + 2).trim());
        }
        if (c >= '0' && c <= '9') {
            int j = sp;
            while (j < line.length() && line.charAt(j) >= '0' && line.charAt(j) <= '9' && j - sp < 9) j++;
            if (j < line.length() && (line.charAt(j) == '.' || line.charAt(j) == ')')
                    && j + 1 < line.length() && (line.charAt(j + 1) == ' ' || line.charAt(j + 1) == '\t')) {
                String num = line.substring(sp, j);
                return new ListMatch(true, sp / 2, num + ".", line.substring(j + 2).trim());
            }
        }
        return null;
    }

    private static boolean isTableHeaderAndDelimiter(String headerLine, String delimLine) {
        if (headerLine.indexOf('|') < 0 || delimLine.indexOf('|') < 0) return false;
        List<String> delim = splitTableRow(delimLine);
        if (delim.isEmpty()) return false;
        for (String cell : delim) {
            if (!isTableDelimCell(cell)) return false;
        }
        List<String> header = splitTableRow(headerLine);
        if (header.size() != delim.size()) return false;
        if (header.size() == 1) {
            String ht = headerLine.trim(), dt = delimLine.trim();
            return ht.startsWith("|") && ht.endsWith("|") && dt.startsWith("|") && dt.endsWith("|");
        }
        return true;
    }

    private static boolean isTableDelimCell(String cell) {
        String s = cell.trim();
        if (s.isEmpty()) return false;
        int start = s.charAt(0) == ':' ? 1 : 0;
        int end = s.charAt(s.length() - 1) == ':' ? s.length() - 1 : s.length();
        if (end <= start) return false;
        for (int i = start; i < end; i++) {
            if (s.charAt(i) != '-') return false;
        }
        return true;
    }

    private static boolean isTableBodyRow(String line) {
        if (isBlank(line) || line.indexOf('|') < 0) return false;
        if (matchFenceOpen(line) != null || matchHeading(line) != null || isHr(line) || isBlockquote(line)) return false;
        return true;
    }

    static List<String> splitTableRow(String line) {
        String s = line.trim();
        int start = s.startsWith("|") ? 1 : 0;
        int end = s.length();
        if (end > start && s.charAt(end - 1) == '|') {
            int bs = 0;
            for (int k = end - 2; k >= start && s.charAt(k) == '\\'; k--) bs++;
            if (bs % 2 == 0) end--;
        }
        List<String> cells = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        int i = start;
        while (i < end) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < end && s.charAt(i + 1) == '|') {
                cur.append('|');
                i += 2;
            } else if (c == '\\' && i + 1 < end && s.charAt(i + 1) == '`') {
                cur.append('\\').append('`');
                i += 2;
            } else if (c == '`') {
                int ticks = countRun(s, i, end, '`');
                int close = findClosingTicks(s, i + ticks, end, ticks);
                if (close >= 0) {
                    int spanEnd = close + ticks;
                    for (int k = i; k < spanEnd; k++) {
                        char sc = s.charAt(k);
                        if (sc == '\\' && k + 1 < spanEnd && s.charAt(k + 1) == '|') {
                            cur.append('|');
                            k++;
                        } else {
                            cur.append(sc);
                        }
                    }
                    i = spanEnd;
                } else {
                    cur.append(s, i, i + ticks);
                    i += ticks;
                }
            } else if (c == '|') {
                cells.add(cur.toString().trim());
                cur.setLength(0);
                i++;
            } else {
                cur.append(c);
                i++;
            }
        }
        cells.add(cur.toString().trim());
        return cells;
    }

    // ── Inline parsing ──

    static List<Span> parseInline(String text) {
        if (text == null || text.isEmpty()) return Collections.emptyList();
        List<Span> out = new ArrayList<>();
        parseInlineRange(text, 0, text.length(), 0, "", 0, out);
        return out;
    }

    private static void parseInlineRange(String s, int start, int end, int style, String url, int depth, List<Span> out) {
        if (start >= end) return;
        if (depth >= MAX_INLINE_DEPTH) {
            appendSpan(out, s.substring(start, end), style, url);
            return;
        }
        StringBuilder plain = new StringBuilder();
        int i = start;
        while (i < end) {
            char c = s.charAt(i);

            // Backslash escape for ASCII markdown punctuation
            if (c == '\\' && i + 1 < end && isEscapable(s.charAt(i + 1))) {
                plain.append(s.charAt(i + 1));
                i += 2;
                continue;
            }

            // Inline code span (`code` or ``code``)
            if (c == '`') {
                int ticks = countRun(s, i, end, '`');
                int close = findClosingTicks(s, i + ticks, end, ticks);
                if (close >= 0) {
                    flushPlain(plain, style, url, out);
                    String code = s.substring(i + ticks, close);
                    if (code.length() >= 2 && code.charAt(0) == ' ' && code.charAt(code.length() - 1) == ' '
                            && !isAllSpaces(code)) {
                        code = code.substring(1, code.length() - 1);
                    }
                    appendSpan(out, code, style | STYLE_CODE, url);
                    i = close + ticks;
                    continue;
                }
                for (int k = 0; k < ticks; k++) plain.append('`');
                i += ticks;
                continue;
            }

            // Image ![alt](url) -> render alt cleanly without raw markdown syntax
            if (c == '!' && i + 1 < end && s.charAt(i + 1) == '[') {
                LinkMatch img = matchLink(s, i + 1, end);
                if (img != null) {
                    flushPlain(plain, style, url, out);
                    if (img.labelEnd > img.labelStart) {
                        parseInlineRange(s, img.labelStart, img.labelEnd, style, url, depth + 1, out);
                    }
                    i = img.nextIdx;
                    continue;
                }
            }

            // Link [label](url)
            if (c == '[' && (style & STYLE_LINK) == 0) {
                LinkMatch lm = matchLink(s, i, end);
                if (lm != null) {
                    flushPlain(plain, style, url, out);
                    String target = s.substring(lm.urlStart, lm.urlEnd).trim();
                    if (lm.labelEnd > lm.labelStart) {
                        parseInlineRange(s, lm.labelStart, lm.labelEnd, style | STYLE_LINK, target, depth + 1, out);
                    } else if (!target.isEmpty()) {
                        appendSpan(out, target, style | STYLE_LINK, target);
                    }
                    i = lm.nextIdx;
                    continue;
                }
            }

            // Strikethrough ~~text~~
            if (c == '~' && i + 1 < end && s.charAt(i + 1) == '~' && (style & STYLE_STRIKE) == 0) {
                if (i + 2 < end && !Character.isWhitespace(s.charAt(i + 2))) {
                    int close = findClosingDelim(s, i + 2, end, '~', 2, false);
                    if (close > i + 2) {
                        flushPlain(plain, style, url, out);
                        parseInlineRange(s, i + 2, close, style | STYLE_STRIKE, url, depth + 1, out);
                        i = close + 2;
                        continue;
                    }
                }
            }

            // Emphasis and strong: *, **, ***, _, __, ___
            if (c == '*' || c == '_') {
                boolean under = (c == '_');
                int run = countRun(s, i, end, c);
                boolean boundaryOk = !under || i == start || !isWordChar(s.charAt(i - 1));
                if (boundaryOk && i + run < end && !Character.isWhitespace(s.charAt(i + run))) {
                    // Try 3 (bold+italic), then 2 (bold), then 1 (italic)
                    if (run >= 3 && ((style & (STYLE_BOLD | STYLE_ITALIC)) != (STYLE_BOLD | STYLE_ITALIC))) {
                        int close = findClosingDelim(s, i + 3, end, c, 3, under);
                        if (close > i + 3) {
                            flushPlain(plain, style, url, out);
                            parseInlineRange(s, i + 3, close, style | STYLE_BOLD | STYLE_ITALIC, url, depth + 1, out);
                            i = close + 3;
                            continue;
                        }
                    }
                    if (run >= 2 && (style & STYLE_BOLD) == 0) {
                        int close = findClosingDelim(s, i + 2, end, c, 2, under);
                        if (close > i + 2) {
                            flushPlain(plain, style, url, out);
                            parseInlineRange(s, i + 2, close, style | STYLE_BOLD, url, depth + 1, out);
                            i = close + 2;
                            continue;
                        }
                    }
                    if (run == 1 && (style & STYLE_ITALIC) == 0) {
                        int close = findClosingDelim(s, i + 1, end, c, 1, under);
                        if (close > i + 1) {
                            flushPlain(plain, style, url, out);
                            parseInlineRange(s, i + 1, close, style | STYLE_ITALIC, url, depth + 1, out);
                            i = close + 1;
                            continue;
                        }
                    }
                }
                // Unmatched delimiter run: emit literally without re-scanning each char
                for (int k = 0; k < run; k++) plain.append(c);
                i += run;
                continue;
            }

            plain.append(c);
            i++;
        }
        flushPlain(plain, style, url, out);
    }

    private static void flushPlain(StringBuilder plain, int style, String url, List<Span> out) {
        if (plain.length() == 0) return;
        appendSpan(out, plain.toString(), style, url);
        plain.setLength(0);
    }

    private static void appendSpan(List<Span> out, String text, int style, String url) {
        if (text.isEmpty()) return;
        if (!out.isEmpty()) {
            Span last = out.get(out.size() - 1);
            if (last.style == style && last.url.equals(url)) {
                out.set(out.size() - 1, new Span(last.text + text, style, url));
                return;
            }
        }
        out.add(new Span(text, style, url));
    }

    private static boolean isEscapable(char c) {
        return c == '\\' || c == '`' || c == '*' || c == '_' || c == '{' || c == '}'
                || c == '[' || c == ']' || c == '(' || c == ')' || c == '#' || c == '+'
                || c == '-' || c == '.' || c == '!' || c == '~' || c == '|';
    }

    private static boolean isWordChar(char c) {
        return Character.isLetterOrDigit(c) || c == '_';
    }

    private static boolean isAllSpaces(String s) {
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) != ' ') return false;
        }
        return true;
    }

    private static int countRun(String s, int from, int end, char ch) {
        int j = from;
        while (j < end && s.charAt(j) == ch) j++;
        return j - from;
    }

    private static int findClosingTicks(String s, int from, int end, int ticks) {
        int i = from;
        while (i < end) {
            if (s.charAt(i) == '`') {
                int run = countRun(s, i, end, '`');
                if (run == ticks) return i;
                i += run;
            } else {
                i++;
            }
        }
        return -1;
    }

    private static final class LinkMatch {
        final int labelStart, labelEnd, urlStart, urlEnd, nextIdx;

        LinkMatch(int labelStart, int labelEnd, int urlStart, int urlEnd, int nextIdx) {
            this.labelStart = labelStart;
            this.labelEnd = labelEnd;
            this.urlStart = urlStart;
            this.urlEnd = urlEnd;
            this.nextIdx = nextIdx;
        }
    }

    private static LinkMatch matchLink(String s, int openBracket, int end) {
        int i = openBracket + 1;
        int brackets = 0;
        int closeBracket = -1;
        while (i < end) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < end) {
                i += 2;
                continue;
            }
            if (c == '`') {
                int ticks = countRun(s, i, end, '`');
                int close = findClosingTicks(s, i + ticks, end, ticks);
                i = close >= 0 ? close + ticks : i + ticks;
                continue;
            }
            if (c == '[') {
                brackets++;
            } else if (c == ']') {
                if (brackets == 0) {
                    closeBracket = i;
                    break;
                }
                brackets--;
            }
            i++;
        }
        if (closeBracket < 0 || closeBracket + 1 >= end || s.charAt(closeBracket + 1) != '(') return null;
        int urlStart = closeBracket + 2;
        int j = urlStart;
        int parens = 0;
        while (j < end) {
            char c = s.charAt(j);
            if (c == '\n' || c == '\r') return null;
            if (c == '\\' && j + 1 < end) {
                j += 2;
                continue;
            }
            if (c == '(') {
                parens++;
            } else if (c == ')') {
                if (parens == 0) {
                    return new LinkMatch(openBracket + 1, closeBracket, urlStart, j, j + 1);
                }
                parens--;
            }
            j++;
        }
        return null;
    }

    private static int findClosingDelim(String s, int from, int end, char ch, int len, boolean requireWordBoundary) {
        int i = from;
        while (i < end) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < end) {
                i += 2;
                continue;
            }
            if (c == '`') {
                int ticks = countRun(s, i, end, '`');
                int close = findClosingTicks(s, i + ticks, end, ticks);
                i = close >= 0 ? close + ticks : i + ticks;
                continue;
            }
            if (c == ch) {
                int run = countRun(s, i, end, ch);
                boolean canClose = i > from && !Character.isWhitespace(s.charAt(i - 1));
                // For single * or _, skip a double ** / __ run inside (e.g. *a **b** c*) while allowing *** at end
                if (len == 1 && run == 2) {
                    i += run;
                    continue;
                }
                if (run >= len && canClose) {
                    int closePos = i + run - len;
                    int after = closePos + len;
                    boolean rightOk = !requireWordBoundary || after >= end || !isWordChar(s.charAt(after));
                    if (rightOk) return closePos;
                }
                i += run;
                continue;
            }
            i++;
        }
        return -1;
    }

    // ── Plain-text preview (single-line notification text & TalkBack) ──

    static String plainPreview(String md) {
        List<Block> blocks = parse(md);
        if (blocks.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        appendBlocksPlain(blocks, sb);
        return collapseWhitespace(sb.toString());
    }

    private static void appendBlocksPlain(List<Block> blocks, StringBuilder sb) {
        for (Block b : blocks) {
            String part = blockPlain(b);
            if (part.isEmpty()) continue;
            if (sb.length() > 0) sb.append(' ');
            sb.append(part);
        }
    }

    private static String blockPlain(Block b) {
        switch (b.kind) {
            case HEADING:
            case PARAGRAPH:
                return inlinePlain(b.text);
            case CODE_BLOCK:
                return collapseWhitespace(b.text);
            case UNORDERED_LIST: {
                StringBuilder sb = new StringBuilder();
                for (ListItem it : b.items) {
                    String t = inlinePlain(it.text);
                    if (t.isEmpty()) continue;
                    if (sb.length() > 0) sb.append(" \u00B7 ");
                    sb.append(t);
                }
                return sb.toString();
            }
            case ORDERED_LIST: {
                StringBuilder sb = new StringBuilder();
                for (ListItem it : b.items) {
                    String t = inlinePlain(it.text);
                    if (t.isEmpty()) continue;
                    if (sb.length() > 0) sb.append(" \u00B7 ");
                    sb.append(it.marker).append(' ').append(t);
                }
                return sb.toString();
            }
            case BLOCKQUOTE: {
                StringBuilder sb = new StringBuilder();
                appendBlocksPlain(b.children, sb);
                return sb.toString();
            }
            case TABLE: {
                StringBuilder sb = new StringBuilder();
                for (List<String> row : b.rows) {
                    StringBuilder r = new StringBuilder();
                    for (String cell : row) {
                        String t = inlinePlain(cell);
                        if (t.isEmpty()) continue;
                        if (r.length() > 0) r.append(", ");
                        r.append(t);
                    }
                    if (r.length() == 0) continue;
                    if (sb.length() > 0) sb.append(" \u00B7 ");
                    sb.append(r);
                }
                return sb.toString();
            }
            case HR:
            default:
                return "";
        }
    }

    static String inlinePlain(String text) {
        List<Span> spans = parseInline(text);
        if (spans.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (Span sp : spans) sb.append(sp.text);
        return collapseWhitespace(sb.toString());
    }

    private static String collapseWhitespace(String s) {
        StringBuilder sb = new StringBuilder(s.length());
        boolean prevSpace = true;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isWhitespace(c)) {
                if (!prevSpace) {
                    sb.append(' ');
                    prevSpace = true;
                }
            } else {
                sb.append(c);
                prevSpace = false;
            }
        }
        int len = sb.length();
        if (len > 0 && sb.charAt(len - 1) == ' ') sb.setLength(len - 1);
        return sb.toString();
    }
}
