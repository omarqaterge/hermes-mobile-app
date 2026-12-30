package com.omarqaterge.hermesmobile;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.BackgroundColorSpan;
import android.text.style.ForegroundColorSpan;
import android.text.style.QuoteSpan;
import android.text.style.RelativeSizeSpan;
import android.text.style.StrikethroughSpan;
import android.text.style.StyleSpan;
import android.text.style.TypefaceSpan;
import android.text.style.UnderlineSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TableLayout;
import android.widget.TableRow;
import android.widget.TextView;
import java.util.List;

/**
 * Renders Markdown replies for the island panel's Done state ({@link #buildView}), the Done notification card
 * ({@link #forNotification}), and single-line notification previews / TalkBack ({@link #plainPreview}).
 *
 * Pure parsing lives in {@link IslandMarkdownParser} (zero Android imports). {@link #forNotification} uses only
 * standard API-26+ {@code ParcelableSpan}s so rich formatting survives Binder IPC into {@code Notification.BigTextStyle}.
 */
final class IslandMarkdown {
    private IslandMarkdown() {}

    /** Plain single-line text with Markdown syntax stripped (for notification previews and TalkBack). */
    static String plainPreview(String md) {
        return IslandMarkdownParser.plainPreview(md);
    }

    // ── Notification rich text (ParcelableSpan only for Binder IPC) ──

    /**
     * Formats Markdown into a {@link SpannableStringBuilder} using only standard Android {@code ParcelableSpan}s
     * ({@code StyleSpan}, {@code TypefaceSpan}, {@code ForegroundColorSpan}, {@code StrikethroughSpan},
     * {@code RelativeSizeSpan}, {@code UnderlineSpan}, {@code QuoteSpan}).
     */
    static CharSequence forNotification(String md) {
        List<IslandMarkdownParser.Block> blocks = IslandMarkdownParser.parse(md);
        if (blocks.isEmpty()) return "";
        SpannableStringBuilder out = new SpannableStringBuilder();
        appendNotifBlocks(out, blocks, false);
        return out;
    }

    private static void appendNotifBlocks(SpannableStringBuilder out, List<IslandMarkdownParser.Block> blocks, boolean inQuote) {
        for (int i = 0; i < blocks.size(); i++) {
            IslandMarkdownParser.Block b = blocks.get(i);
            if (out.length() > 0) {
                IslandMarkdownParser.Block prev = i > 0 ? blocks.get(i - 1) : null;
                boolean compact = inQuote || (prev != null && prev.kind == IslandMarkdownParser.BlockKind.HEADING);
                out.append(compact ? "\n" : "\n\n");
            }
            switch (b.kind) {
                case HEADING: {
                    int st = out.length();
                    appendNotifInline(out, b.text);
                    int en = out.length();
                    if (en > st) {
                        out.setSpan(new StyleSpan(Typeface.BOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        if (b.level == 1) out.setSpan(new RelativeSizeSpan(1.12f), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        else if (b.level == 2) out.setSpan(new RelativeSizeSpan(1.06f), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    }
                    break;
                }
                case PARAGRAPH:
                    appendNotifInline(out, b.text);
                    break;
                case CODE_BLOCK: {
                    if (!b.lang.isEmpty()) {
                        int ls = out.length();
                        out.append(b.lang);
                        int le = out.length();
                        out.setSpan(new TypefaceSpan("monospace"), ls, le, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        out.setSpan(new RelativeSizeSpan(0.82f), ls, le, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        out.setSpan(new ForegroundColorSpan(IslandViews.DIM), ls, le, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        if (!b.text.isEmpty()) out.append('\n');
                    }
                    int cs = out.length();
                    out.append(b.text);
                    int ce = out.length();
                    if (ce > cs) {
                        out.setSpan(new TypefaceSpan("monospace"), cs, ce, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        out.setSpan(new RelativeSizeSpan(0.9f), cs, ce, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    }
                    break;
                }
                case UNORDERED_LIST: {
                    for (int k = 0; k < b.items.size(); k++) {
                        IslandMarkdownParser.ListItem it = b.items.get(k);
                        if (k > 0) out.append('\n');
                        for (int s = 0; s < it.indent; s++) out.append("  ");
                        int ms = out.length();
                        out.append("\u2022 ");
                        out.setSpan(new ForegroundColorSpan(IslandViews.GOLD), ms, ms + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        appendNotifInline(out, it.text);
                    }
                    break;
                }
                case ORDERED_LIST: {
                    for (int k = 0; k < b.items.size(); k++) {
                        IslandMarkdownParser.ListItem it = b.items.get(k);
                        if (k > 0) out.append('\n');
                        for (int s = 0; s < it.indent; s++) out.append("  ");
                        int ms = out.length();
                        out.append(it.marker).append(' ');
                        out.setSpan(new ForegroundColorSpan(IslandViews.DIM), ms, ms + it.marker.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        appendNotifInline(out, it.text);
                    }
                    break;
                }
                case BLOCKQUOTE: {
                    int qs = out.length();
                    appendNotifBlocks(out, b.children, true);
                    int qe = out.length();
                    if (qe > qs) {
                        out.setSpan(new QuoteSpan(IslandViews.GOLD), qs, qe, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                        out.setSpan(new StyleSpan(Typeface.ITALIC), qs, qe, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    }
                    break;
                }
                case HR: {
                    int hs = out.length();
                    out.append("\u2014\u2014\u2014\u2014\u2014\u2014");
                    out.setSpan(new ForegroundColorSpan(IslandViews.DIM), hs, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                    break;
                }
                case TABLE: {
                    appendNotifTable(out, b.rows);
                    break;
                }
                default:
                    break;
            }
        }
    }

    private static void appendNotifTable(SpannableStringBuilder out, List<List<String>> rows) {
        if (rows.isEmpty()) return;
        int cols = rows.get(0).size();
        int[] widths = new int[cols];
        String[][] plain = new String[rows.size()][cols];
        for (int r = 0; r < rows.size(); r++) {
            List<String> row = rows.get(r);
            for (int c = 0; c < cols; c++) {
                String cell = c < row.size() ? IslandMarkdownParser.inlinePlain(row.get(c)) : "";
                plain[r][c] = cell;
                if (cell.length() > widths[c]) widths[c] = Math.min(24, cell.length());
            }
        }
        int ts = out.length();
        for (int r = 0; r < rows.size(); r++) {
            if (r > 0) out.append('\n');
            int rs = out.length();
            for (int c = 0; c < cols; c++) {
                if (c > 0) out.append(" | ");
                String cell = plain[r][c];
                out.append(cell);
                if (c < cols - 1) {
                    for (int pad = cell.length(); pad < widths[c]; pad++) out.append(' ');
                }
            }
            if (r == 0 && out.length() > rs) {
                out.setSpan(new StyleSpan(Typeface.BOLD), rs, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        }
        int te = out.length();
        if (te > ts) {
            out.setSpan(new TypefaceSpan("monospace"), ts, te, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            out.setSpan(new RelativeSizeSpan(0.88f), ts, te, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
    }

    private static void appendNotifInline(SpannableStringBuilder out, String text) {
        List<IslandMarkdownParser.Span> spans = IslandMarkdownParser.parseInline(text);
        for (IslandMarkdownParser.Span sp : spans) {
            int st = out.length();
            out.append(sp.text);
            int en = out.length();
            if (en <= st) continue;
            if (sp.isCode()) {
                out.setSpan(new TypefaceSpan("monospace"), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new RelativeSizeSpan(0.9f), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new ForegroundColorSpan(IslandViews.GOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isBoldItalic()) {
                out.setSpan(new StyleSpan(Typeface.BOLD_ITALIC), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            } else if (sp.isBold()) {
                out.setSpan(new StyleSpan(Typeface.BOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            } else if (sp.isItalic()) {
                out.setSpan(new StyleSpan(Typeface.ITALIC), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isStrike()) {
                out.setSpan(new StrikethroughSpan(), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isLink()) {
                out.setSpan(new ForegroundColorSpan(IslandViews.GOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new UnderlineSpan(), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        }
    }

    // ── IslandPanel view tree (dark palette matching chat .md rules) ──

    /** Builds a vertical {@link LinearLayout} rendering Markdown in {@link IslandViews}'s dark palette. */
    static View buildView(Context c, String md) {
        LinearLayout root = new LinearLayout(c);
        root.setOrientation(LinearLayout.VERTICAL);
        List<IslandMarkdownParser.Block> blocks = IslandMarkdownParser.parse(md);
        addBlockViews(c, root, blocks, IslandViews.TEXT);
        return root;
    }

    private static void addBlockViews(Context c, LinearLayout container, List<IslandMarkdownParser.Block> blocks, int baseColor) {
        IslandMarkdownParser.BlockKind prev = null;
        for (IslandMarkdownParser.Block b : blocks) {
            View v = buildBlockView(c, b, baseColor);
            if (v == null) continue;
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            if (prev != null) {
                float topDp;
                if (b.kind == IslandMarkdownParser.BlockKind.HEADING) topDp = 12;
                else if (prev == IslandMarkdownParser.BlockKind.HEADING) topDp = 5;
                else if (b.kind == IslandMarkdownParser.BlockKind.HR || prev == IslandMarkdownParser.BlockKind.HR) topDp = 10;
                else if (b.kind == IslandMarkdownParser.BlockKind.CODE_BLOCK || b.kind == IslandMarkdownParser.BlockKind.TABLE) topDp = 9;
                else topDp = 8;
                lp.topMargin = Math.round(IslandViews.dp(c, topDp));
            }
            container.addView(v, lp);
            prev = b.kind;
        }
    }

    private static View buildBlockView(Context c, IslandMarkdownParser.Block b, int baseColor) {
        switch (b.kind) {
            case HEADING:
                return buildHeading(c, b.level, b.text, baseColor);
            case PARAGRAPH: {
                TextView tv = IslandViews.text(c, 15, 21, 400, baseColor);
                tv.setText(buildViewInline(b.text));
                return tv;
            }
            case CODE_BLOCK:
                return buildCodeBlock(c, b.lang, b.text);
            case UNORDERED_LIST:
                return buildList(c, b.items, false, baseColor);
            case ORDERED_LIST:
                return buildList(c, b.items, true, baseColor);
            case BLOCKQUOTE:
                return buildBlockquote(c, b.children);
            case HR:
                return buildHr(c);
            case TABLE:
                return buildTable(c, b.rows);
            default:
                return null;
        }
    }

    private static TextView buildHeading(Context c, int level, String text, int baseColor) {
        float size, line;
        int color = baseColor;
        switch (level) {
            case 1:
                size = 19.5f;
                line = 24.5f;
                break;
            case 2:
                size = 17.25f;
                line = 22f;
                break;
            case 3:
                size = 15.5f;
                line = 20f;
                break;
            default:
                size = 14.5f;
                line = 19f;
                color = IslandViews.DIM;
                break;
        }
        TextView tv = IslandViews.text(c, size, line, 600, color);
        tv.setLetterSpacing(-0.01f);
        tv.setText(buildViewInline(text));
        return tv;
    }

    private static View buildCodeBlock(Context c, String lang, String code) {
        LinearLayout card = new LinearLayout(c);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = IslandViews.round(IslandViews.CODE, IslandViews.dp(c, 12));
        bg.setStroke(Math.max(1, Math.round(IslandViews.dp(c, 1))), IslandViews.CODE_EDGE);
        card.setBackground(bg);
        card.setClipToOutline(true);

        int padH = Math.round(IslandViews.dp(c, 12));
        boolean hasLang = !lang.isEmpty();
        if (hasLang) {
            TextView header = IslandViews.text(c, 11.5f, 15, 600, IslandViews.DIM);
            header.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            header.setLetterSpacing(0.015f);
            header.setSingleLine(true);
            header.setPadding(padH, Math.round(IslandViews.dp(c, 6)), padH, Math.round(IslandViews.dp(c, 6)));
            header.setText(lang);
            card.addView(header, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            View divider = new View(c);
            divider.setBackgroundColor(IslandViews.HAIRLINE);
            card.addView(divider, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(IslandViews.dp(c, 1)))));
        }

        HorizontalScrollView hsv = new HorizontalScrollView(c);
        hsv.setHorizontalScrollBarEnabled(true);
        hsv.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        hsv.setFillViewport(true);

        TextView tv = IslandViews.text(c, 13, 18.5f, 400, IslandViews.CODE_TEXT);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setHorizontallyScrolling(true);
        int padTop = Math.round(IslandViews.dp(c, hasLang ? 8 : 10));
        int padBot = Math.round(IslandViews.dp(c, 10));
        tv.setPadding(padH, padTop, padH, padBot);
        tv.setText(code);
        hsv.addView(tv, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        card.addView(hsv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return card;
    }

    private static View buildList(Context c, List<IslandMarkdownParser.ListItem> items, boolean ordered, int baseColor) {
        LinearLayout list = new LinearLayout(c);
        list.setOrientation(LinearLayout.VERTICAL);
        int itemGap = Math.round(IslandViews.dp(c, 4));
        for (int i = 0; i < items.size(); i++) {
            IslandMarkdownParser.ListItem it = items.get(i);
            LinearLayout row = new LinearLayout(c);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.TOP);
            int leftPad = Math.round(IslandViews.dp(c, 2 + it.indent * 14));
            row.setPadding(leftPad, 0, 0, 0);

            TextView marker = IslandViews.text(c, ordered ? 14 : 15, 21, ordered ? 500 : 600, IslandViews.DIM);
            marker.setText(ordered ? it.marker : "\u2022");
            marker.setMinimumWidth(Math.round(IslandViews.dp(c, ordered ? 20 : 12)));
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            mlp.rightMargin = Math.round(IslandViews.dp(c, 6));
            row.addView(marker, mlp);

            TextView body = IslandViews.text(c, 15, 21, 400, baseColor);
            body.setText(buildViewInline(it.text));
            row.addView(body, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            if (i > 0) rlp.topMargin = itemGap;
            list.addView(row, rlp);
        }
        return list;
    }

    private static View buildBlockquote(Context c, List<IslandMarkdownParser.Block> children) {
        LinearLayout row = new LinearLayout(c);
        row.setOrientation(LinearLayout.HORIZONTAL);
        int padV = Math.round(IslandViews.dp(c, 2));
        row.setPadding(0, padV, 0, padV);

        View bar = new View(c);
        bar.setBackground(IslandViews.round(IslandViews.GOLD, IslandViews.dp(c, 1.5f)));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                Math.max(2, Math.round(IslandViews.dp(c, 3))), ViewGroup.LayoutParams.MATCH_PARENT);
        blp.rightMargin = Math.round(IslandViews.dp(c, 11));
        row.addView(bar, blp);

        LinearLayout content = new LinearLayout(c);
        content.setOrientation(LinearLayout.VERTICAL);
        addBlockViews(c, content, children, IslandViews.DIM);
        row.addView(content, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        return row;
    }

    private static View buildHr(Context c) {
        View hr = new View(c);
        hr.setBackgroundColor(IslandViews.HAIRLINE);
        hr.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(IslandViews.dp(c, 1)))));
        return hr;
    }

    private static View buildTable(Context c, List<List<String>> rows) {
        if (rows.isEmpty()) return null;
        LinearLayout card = new LinearLayout(c);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = IslandViews.round(IslandViews.CODE, IslandViews.dp(c, 10));
        bg.setStroke(Math.max(1, Math.round(IslandViews.dp(c, 1))), IslandViews.CODE_EDGE);
        card.setBackground(bg);
        card.setClipToOutline(true);

        HorizontalScrollView hsv = new HorizontalScrollView(c);
        hsv.setHorizontalScrollBarEnabled(true);
        hsv.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        hsv.setFillViewport(true);

        TableLayout table = new TableLayout(c);
        int padH = Math.round(IslandViews.dp(c, 10));
        int padV = Math.round(IslandViews.dp(c, 4));
        table.setPadding(padH, padV, padH, padV);
        int cellPadR = Math.round(IslandViews.dp(c, 14));
        int cellPadV = Math.round(IslandViews.dp(c, 6));

        for (int r = 0; r < rows.size(); r++) {
            List<String> rowData = rows.get(r);
            boolean isHeader = (r == 0);
            TableRow tr = new TableRow(c);
            for (int col = 0; col < rowData.size(); col++) {
                TextView cell = IslandViews.text(c, 13.5f, 18.5f, isHeader ? 600 : 400,
                        isHeader ? IslandViews.DIM : IslandViews.TEXT);
                cell.setPadding(0, cellPadV, col == rowData.size() - 1 ? 0 : cellPadR, cellPadV);
                cell.setText(buildViewInline(rowData.get(col)));
                tr.addView(cell);
            }
            table.addView(tr, new TableLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            if (r < rows.size() - 1) {
                View sep = new View(c);
                sep.setBackgroundColor(IslandViews.HAIRLINE);
                table.addView(sep, new TableLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(IslandViews.dp(c, 1)))));
            }
        }

        hsv.addView(table, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        card.addView(hsv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return card;
    }

    private static CharSequence buildViewInline(String text) {
        List<IslandMarkdownParser.Span> spans = IslandMarkdownParser.parseInline(text);
        SpannableStringBuilder out = new SpannableStringBuilder();
        for (IslandMarkdownParser.Span sp : spans) {
            int st = out.length();
            out.append(sp.text);
            int en = out.length();
            if (en <= st) continue;
            if (sp.isCode()) {
                out.setSpan(new TypefaceSpan("monospace"), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new RelativeSizeSpan(0.88f), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new BackgroundColorSpan(IslandViews.FILL), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new ForegroundColorSpan(IslandViews.GOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isBoldItalic()) {
                out.setSpan(new StyleSpan(Typeface.BOLD_ITALIC), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            } else if (sp.isBold()) {
                out.setSpan(new StyleSpan(Typeface.BOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            } else if (sp.isItalic()) {
                out.setSpan(new StyleSpan(Typeface.ITALIC), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isStrike()) {
                out.setSpan(new StrikethroughSpan(), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            if (sp.isLink()) {
                out.setSpan(new ForegroundColorSpan(IslandViews.GOLD), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new UnderlineSpan(), st, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
        }
        return out;
    }
}
