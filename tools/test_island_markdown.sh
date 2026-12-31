#!/bin/bash
# Tests Markdown parsing and formatting for the island panel's Done state and the Done notification card:
#   1. Pure-JVM IslandMarkdownParser (block parsing, inline spans, snake_case safety, plainPreview).
#   2. Source rules across IslandMarkdown, HermesService, IslandPanel, IslandProgress, and the plugin.
#   3. Plugin _short_md helper (when python3 is present): preserves Markdown/newlines, trims cleanly, closes open fences.
# Needs javac 11+. Run by tools/java-check.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/src/com/omarqaterge/hermesmobile" "$T/classes"
cp android/src/com/omarqaterge/hermesmobile/IslandMarkdownParser.java "$T/src/com/omarqaterge/hermesmobile/"
cat > "$T/src/com/omarqaterge/hermesmobile/IslandMarkdownTest.java" <<'JAVA'
package com.omarqaterge.hermesmobile;
import java.util.List;
public class IslandMarkdownTest {
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "PASS  " : "FAIL  ") + what); if (!ok) fails++; }

    public static void main(String[] args) {
        // ── Empty & whitespace ──
        check(IslandMarkdownParser.parse(null).isEmpty(), "null produces no blocks");
        check(IslandMarkdownParser.parse("").isEmpty(), "empty string produces no blocks");
        check(IslandMarkdownParser.parse("   \n\t  \n").isEmpty(), "blank lines produce no blocks");
        check(IslandMarkdownParser.plainPreview(null).isEmpty(), "plainPreview(null) is empty");

        // ── ATX headings ──
        List<IslandMarkdownParser.Block> hs = IslandMarkdownParser.parse("# One\n## Two ##\n### Three\n#### Four\n##### Five\n#NoSpace");
        check(hs.size() == 6, "headings + non-heading parsed into 6 blocks");
        check(hs.get(0).kind == IslandMarkdownParser.BlockKind.HEADING && hs.get(0).level == 1 && "One".equals(hs.get(0).text), "H1 heading");
        check(hs.get(1).kind == IslandMarkdownParser.BlockKind.HEADING && hs.get(1).level == 2 && "Two".equals(hs.get(1).text), "H2 strips closing hashes");
        check(hs.get(2).kind == IslandMarkdownParser.BlockKind.HEADING && hs.get(2).level == 3 && "Three".equals(hs.get(2).text), "H3 heading");
        check(hs.get(3).kind == IslandMarkdownParser.BlockKind.HEADING && hs.get(3).level == 4 && "Four".equals(hs.get(3).text), "H4 heading");
        check(hs.get(4).kind == IslandMarkdownParser.BlockKind.HEADING && hs.get(4).level == 4 && "Five".equals(hs.get(4).text), "H5 clamps to level 4");
        check(hs.get(5).kind == IslandMarkdownParser.BlockKind.PARAGRAPH && "#NoSpace".equals(hs.get(5).text), "# without space stays paragraph");

        // ── Paragraphs & CRLF normalization ──
        List<IslandMarkdownParser.Block> ps = IslandMarkdownParser.parse("First line\r\nsecond line\r\n\r\nNext para");
        check(ps.size() == 2 && ps.get(0).kind == IslandMarkdownParser.BlockKind.PARAGRAPH && ps.get(1).kind == IslandMarkdownParser.BlockKind.PARAGRAPH, "two paragraphs across CRLF");
        check("First line\nsecond line".equals(ps.get(0).text), "paragraph keeps soft line break");
        check("Next para".equals(ps.get(1).text), "second paragraph text");

        // ── Fenced code blocks ──
        List<IslandMarkdownParser.Block> cb1 = IslandMarkdownParser.parse("```python\ndef hi():\n    return 1\n```");
        check(cb1.size() == 1 && cb1.get(0).kind == IslandMarkdownParser.BlockKind.CODE_BLOCK, "fenced code block with lang");
        check("python".equals(cb1.get(0).lang), "code block language extracted");
        check("def hi():\n    return 1".equals(cb1.get(0).text), "code block preserves indentation and newlines");

        List<IslandMarkdownParser.Block> cb2 = IslandMarkdownParser.parse("```\nplain code\n```");
        check(cb2.size() == 1 && cb2.get(0).kind == IslandMarkdownParser.BlockKind.CODE_BLOCK && cb2.get(0).lang.isEmpty() && "plain code".equals(cb2.get(0).text), "fenced code block without language");

        List<IslandMarkdownParser.Block> cb3 = IslandMarkdownParser.parse("~~~bash\necho hi\n~~~");
        check(cb3.size() == 1 && cb3.get(0).kind == IslandMarkdownParser.BlockKind.CODE_BLOCK && "bash".equals(cb3.get(0).lang) && "echo hi".equals(cb3.get(0).text), "tilde fenced code block");

        List<IslandMarkdownParser.Block> cb4 = IslandMarkdownParser.parse("```json\n{\"a\": 1}");
        check(cb4.size() == 1 && cb4.get(0).kind == IslandMarkdownParser.BlockKind.CODE_BLOCK && "json".equals(cb4.get(0).lang) && "{\"a\": 1}".equals(cb4.get(0).text), "unclosed fenced code block consumes to EOF");

        List<IslandMarkdownParser.Block> cb5 = IslandMarkdownParser.parse("```inline``` text");
        check(cb5.size() == 1 && cb5.get(0).kind == IslandMarkdownParser.BlockKind.PARAGRAPH, "backticks in info string stay inline paragraph");

        // ── Unordered and ordered lists ──
        List<IslandMarkdownParser.Block> ul = IslandMarkdownParser.parse("- alpha\n  continued\n* beta\n  + nested\n\n- gamma");
        check(ul.size() == 1 && ul.get(0).kind == IslandMarkdownParser.BlockKind.UNORDERED_LIST, "unordered list combines -, *, + and loose blank line");
        check(ul.get(0).items.size() == 4, "unordered list has 4 items");
        check("alpha continued".equals(ul.get(0).items.get(0).text) && ul.get(0).items.get(0).indent == 0, "continuation line joins item text");
        check("nested".equals(ul.get(0).items.get(2).text) && ul.get(0).items.get(2).indent == 1, "nested list item keeps indent");

        List<IslandMarkdownParser.Block> ol = IslandMarkdownParser.parse("1. First\n2. Second\n10) Tenth");
        check(ol.size() == 1 && ol.get(0).kind == IslandMarkdownParser.BlockKind.ORDERED_LIST && ol.get(0).items.size() == 3, "ordered list parsed");
        check("1.".equals(ol.get(0).items.get(0).marker) && "First".equals(ol.get(0).items.get(0).text), "ordered item 1 marker and text");
        check("10.".equals(ol.get(0).items.get(2).marker) && "Tenth".equals(ol.get(0).items.get(2).text), "ordered item 10) normalized to 10.");

        // ── Blockquotes ──
        List<IslandMarkdownParser.Block> bq = IslandMarkdownParser.parse("> Quoted **line**\n> - nested item");
        check(bq.size() == 1 && bq.get(0).kind == IslandMarkdownParser.BlockKind.BLOCKQUOTE, "blockquote parsed");
        check(bq.get(0).children.size() == 2 && bq.get(0).children.get(0).kind == IslandMarkdownParser.BlockKind.PARAGRAPH && bq.get(0).children.get(1).kind == IslandMarkdownParser.BlockKind.UNORDERED_LIST, "blockquote recursively parses children");

        // ── Horizontal rules ──
        List<IslandMarkdownParser.Block> hrs = IslandMarkdownParser.parse("---\n\n***\n\n___\n\n- - -");
        check(hrs.size() == 4 && hrs.get(0).kind == IslandMarkdownParser.BlockKind.HR && hrs.get(1).kind == IslandMarkdownParser.BlockKind.HR && hrs.get(2).kind == IslandMarkdownParser.BlockKind.HR && hrs.get(3).kind == IslandMarkdownParser.BlockKind.HR, "all horizontal rule variants parsed");

        // ── Tables ──
        List<IslandMarkdownParser.Block> tb = IslandMarkdownParser.parse("| Key | Value |\n| :--- | ---: |\n| `a|b` | 1 |\n| c\\|d | 2 | extra |");
        check(tb.size() == 1 && tb.get(0).kind == IslandMarkdownParser.BlockKind.TABLE, "pipe table parsed");
        check(tb.get(0).rows.size() == 3, "table has header + 2 body rows");
        check("Key".equals(tb.get(0).rows.get(0).get(0)) && "Value".equals(tb.get(0).rows.get(0).get(1)), "table header cells");
        check("`a|b`".equals(tb.get(0).rows.get(1).get(0)) && "1".equals(tb.get(0).rows.get(1).get(1)), "pipe inside inline code does not split table cell");
        check("c|d".equals(tb.get(0).rows.get(2).get(0)) && tb.get(0).rows.get(2).size() == 2, "escaped pipe kept and extra columns trimmed");

        // Multi-backtick inline code spans, unclosed backticks, and escaped pipes in splitTableRow
        List<String> r1 = IslandMarkdownParser.splitTableRow("| `a|b` | ok |");
        check(r1.size() == 2 && "`a|b`".equals(r1.get(0)) && "ok".equals(r1.get(1)), "1-backtick code span with pipe keeps 2 columns");
        List<String> r2 = IslandMarkdownParser.splitTableRow("| ``a|b`` | ok |");
        check(r2.size() == 2 && "``a|b``".equals(r2.get(0)) && "ok".equals(r2.get(1)), "2-backtick code span with pipe keeps 2 columns");
        List<String> r2s = IslandMarkdownParser.splitTableRow("| ``a | b`` | ok |");
        check(r2s.size() == 2 && "``a | b``".equals(r2s.get(0)) && "ok".equals(r2s.get(1)), "2-backtick code span with spaced pipe keeps 2 columns");
        List<String> r2inner = IslandMarkdownParser.splitTableRow("| ``a `|` b`` | ok |");
        check(r2inner.size() == 2 && "``a `|` b``".equals(r2inner.get(0)) && "ok".equals(r2inner.get(1)), "2-backtick code span containing single backticks and pipe keeps 2 columns");
        List<String> r3 = IslandMarkdownParser.splitTableRow("| ```a|b``` | ok |");
        check(r3.size() == 2 && "```a|b```".equals(r3.get(0)) && "ok".equals(r3.get(1)), "3-backtick code span with pipe keeps 2 columns");
        List<String> rUnclosed = IslandMarkdownParser.splitTableRow("| `unclosed | second |");
        check(rUnclosed.size() == 2 && "`unclosed".equals(rUnclosed.get(0)) && "second".equals(rUnclosed.get(1)), "unclosed single backtick does not swallow column separator");
        List<String> rUnclosed2 = IslandMarkdownParser.splitTableRow("| ``unclosed | second |");
        check(rUnclosed2.size() == 2 && "``unclosed".equals(rUnclosed2.get(0)) && "second".equals(rUnclosed2.get(1)), "unclosed double backticks do not swallow column separator");
        List<String> rEsc = IslandMarkdownParser.splitTableRow("| a\\|b | ``c\\|d`` | e |");
        check(rEsc.size() == 3 && "a|b".equals(rEsc.get(0)) && "``c|d``".equals(rEsc.get(1)) && "e".equals(rEsc.get(2)), "escaped pipes work outside and inside multi-backtick code spans");

        // ── Inline spans ──
        List<IslandMarkdownParser.Span> s1 = IslandMarkdownParser.parseInline("Hello **bold** and __also__");
        check(s1.size() == 4 && s1.get(1).isBold() && "bold".equals(s1.get(1).text) && s1.get(3).isBold() && "also".equals(s1.get(3).text), "**bold** and __bold__");

        List<IslandMarkdownParser.Span> s2 = IslandMarkdownParser.parseInline("*it* and _em_");
        check(s2.size() == 3 && s2.get(0).isItalic() && "it".equals(s2.get(0).text) && s2.get(2).isItalic() && "em".equals(s2.get(2).text), "*italic* and _italic_");

        List<IslandMarkdownParser.Span> s3 = IslandMarkdownParser.parseInline("***both*** and ___both2___");
        check(s3.size() == 3 && s3.get(0).isBoldItalic() && "both".equals(s3.get(0).text) && s3.get(2).isBoldItalic() && "both2".equals(s3.get(2).text), "***bold italic*** and ___bold italic___");

        List<IslandMarkdownParser.Span> snake = IslandMarkdownParser.parseInline("call my_snake_case_fn and foo_bar_baz");
        check(snake.size() == 1 && snake.get(0).isPlain() && "call my_snake_case_fn and foo_bar_baz".equals(snake.get(0).text), "snake_case identifiers are never italicized");

        List<IslandMarkdownParser.Span> strike = IslandMarkdownParser.parseInline("old ~~removed~~ text");
        check(strike.size() == 3 && strike.get(1).isStrike() && "removed".equals(strike.get(1).text), "~~strikethrough~~");

        List<IslandMarkdownParser.Span> code = IslandMarkdownParser.parseInline("run `**not bold**` and ``a `b` c``");
        check(code.size() == 4 && code.get(1).isCode() && !code.get(1).isBold() && "**not bold**".equals(code.get(1).text), "inline code suppresses nested formatting");
        check(code.get(3).isCode() && "a `b` c".equals(code.get(3).text), "double-backtick inline code strips single padding spaces");

        List<IslandMarkdownParser.Span> link = IslandMarkdownParser.parseInline("see [the **docs**](https://example.com/a(b)) and ![pic](x.png)");
        check(link.size() == 4 && link.get(1).isLink() && "the ".equals(link.get(1).text) && "https://example.com/a(b)".equals(link.get(1).url), "link parses URL with balanced parens");
        check(link.get(2).isLink() && link.get(2).isBold() && "docs".equals(link.get(2).text), "link preserves nested bold formatting");
        check(" and pic".equals(link.get(3).text) && link.get(3).isPlain(), "image renders alt text cleanly");

        List<IslandMarkdownParser.Span> esc = IslandMarkdownParser.parseInline("\\*literal\\* and 2 * 3 * 4");
        check(esc.size() == 1 && esc.get(0).isPlain() && "*literal* and 2 * 3 * 4".equals(esc.get(0).text), "backslash escapes and spaced asterisks stay plain");

        List<IslandMarkdownParser.Span> nested = IslandMarkdownParser.parseInline("**outer *inner* end** and *a **b** c*");
        check(nested.get(0).isBold() && !nested.get(0).isItalic() && "outer ".equals(nested.get(0).text), "nested bold+italic prefix");
        check(nested.get(1).isBoldItalic() && "inner".equals(nested.get(1).text), "nested bold+italic inner");
        check(nested.get(4).isItalic() && !nested.get(4).isBold() && "a ".equals(nested.get(4).text), "italic with nested bold prefix");
        check(nested.get(5).isBoldItalic() && "b".equals(nested.get(5).text), "italic with nested bold inner");

        // ── plainPreview ──
        String md = "## Build OK\n\nRan `gradle test` with **0** failures.\n\n- [Report](https://example.com)\n- _All_ ~~old~~ checks passed\n\n---\n> Note: ready";
        String prev = IslandMarkdownParser.plainPreview(md);
        check("Build OK Ran gradle test with 0 failures. Report · All old checks passed Note: ready".equals(prev),
                "plainPreview strips Markdown cleanly: " + prev);

        String olPrev = IslandMarkdownParser.plainPreview("1. First\n2. Second");
        check("1. First · 2. Second".equals(olPrev), "plainPreview keeps ordered numbers: " + olPrev);

        if (fails > 0) {
            System.err.println("FAILED: " + fails);
            System.exit(1);
        }
        System.out.println("\nALL PASSED");
    }
}
JAVA
javac -encoding UTF-8 -source 11 -target 11 -Xlint:-options -d "$T/classes" \
  "$T/src/com/omarqaterge/hermesmobile/IslandMarkdownParser.java" \
  "$T/src/com/omarqaterge/hermesmobile/IslandMarkdownTest.java"
java -cp "$T/classes" com.omarqaterge.hermesmobile.IslandMarkdownTest

# ── Source rules & plugin _short_md check ──
python3 - <<'PY'
import importlib.util
import pathlib
import re
import sys

root = pathlib.Path(".")
fails = 0

def check(ok, what):
    global fails
    print(("PASS  " if ok else "FAIL  ") + what)
    if not ok:
        fails += 1

md_java = (root / "android/src/com/omarqaterge/hermesmobile/IslandMarkdown.java").read_text(encoding="utf-8")
svc_java = (root / "android/src/com/omarqaterge/hermesmobile/HermesService.java").read_text(encoding="utf-8")
panel_java = (root / "android/src/com/omarqaterge/hermesmobile/IslandPanel.java").read_text(encoding="utf-8")
prog_java = (root / "android/src/com/omarqaterge/hermesmobile/IslandProgress.java").read_text(encoding="utf-8")
plug_py = (root / "hermes-plugin/hermes-mobile/__init__.py").read_text(encoding="utf-8")

# IslandMarkdown.forNotification must only use standard ParcelableSpans (no ClickableSpan/URLSpan/custom CharacterStyle)
notif_part = md_java.split("static CharSequence forNotification", 1)[1].split("// ── IslandPanel view tree", 1)[0]
for bad in ("ClickableSpan", "URLSpan", "ReplacementSpan", "CharacterStyle", "MetricAffectingSpan", "BackgroundColorSpan"):
    check(bad not in notif_part, f"forNotification never uses {bad}")
for good in ("StyleSpan", "TypefaceSpan", "ForegroundColorSpan", "StrikethroughSpan", "RelativeSizeSpan", "QuoteSpan"):
    check(good in notif_part, f"forNotification uses standard ParcelableSpan {good}")
check("URLSpan" not in md_java and "LinkMovementMethod" not in md_java, "IslandMarkdown links never auto-open or bypass taint rules")

# HermesService flash + doneNotification
flash_m = re.search(r'case "flash":(.*?)case "approval":', svc_java, re.S)
check(flash_m is not None, "located flash case in HermesService")
if flash_m:
    fb = flash_m.group(1)
    check('e.optString("reply_md", "")' in fb and 'NotifyPrivacy.safeReply' in fb, "flash prefers reply_md and passes through NotifyPrivacy.safeReply")
    check('stored.remove("reply_md")' in fb, "phone-data flash strips reply_md from doneInfo")

done_m = re.search(r'Notification doneNotification\(String sub\)(.*?)Notification flashNotification', svc_java, re.S)
check(done_m is not None, "located doneNotification in HermesService")
if done_m:
    db = done_m.group(1)
    check('info.optString("reply_md", "")' in db and 'NotifyPrivacy.safeReply' in db, "doneNotification prefers reply_md through NotifyPrivacy.safeReply")
    check("IslandMarkdown.plainPreview(reply)" in db, "doneNotification uses plainPreview for contentText")
    check("IslandMarkdown.forNotification(reply)" in db, "doneNotification uses forNotification for BigTextStyle")
    check("lastDone.containsKey(latestId)" in db and "islandIntent(latestId, IslandState.DONE)" in db,
          "single-chat Done card opens IslandPanel on IslandState.DONE when lastDone exists")

# IslandPanel handles IslandState.DONE in onCreate and onNewIntent
check("boolean isDone = IslandState.DONE.equals(kind);" in panel_java, "IslandPanel.onCreate handles IslandState.DONE")
check("if (IslandState.DONE.equals(intent.getStringExtra(EXTRA_KIND)))" in panel_java and "swapToDone(d)" in panel_java,
      "IslandPanel.onNewIntent handles IslandState.DONE via swapToDone")

# IslandProgress renders Done with IslandMarkdown.buildView and announces plainPreview
check("IslandMarkdown.buildView(p, d.reply)" in prog_java, "IslandProgress.buildDone renders reply via IslandMarkdown.buildView")
check("IslandMarkdown.plainPreview(d.reply)" in prog_java, "IslandProgress.toDone announces plainPreview for TalkBack")

# Plugin: _short_md exists, passed only when not phone_data
reply_branch = re.search(r'elif completed or text:(.*?)def _load', plug_py, re.S)
check(reply_branch is not None, "located reply/flash branch in plugin")
if reply_branch:
    rb = reply_branch.group(1)
    pd_part, normal_part = rb.split("        else:", 1)
    check("reply_md" not in pd_part, "plugin NEVER sends reply_md on phone_data flash")
    check("reply=_short(text or \"\", 300)" in normal_part and "reply_md=_short_md(text or \"\", 2400)" in normal_part,
          "plugin sends both reply and reply_md on non-phone-data flash")

# Test _short_md behavior directly by extracting its function definition
fn_m = re.search(r'(def _short_md\(v, n=2400\) -> str:.*?\n    return part \+ "\u2026")', plug_py, re.S)
check(fn_m is not None, "extracted _short_md from plugin")
if fn_m:
    ns = {}
    exec(fn_m.group(1), ns)
    _short_md = ns["_short_md"]
    check(_short_md("  # Hi\r\n\r\n- a\r\n- b  ", 200) == "# Hi\n\n- a\n- b", "_short_md normalizes CRLF and strips outer whitespace")
    long_txt = "word " * 100
    trimmed = _short_md(long_txt, 60)
    check(len(trimmed) <= 60 and trimmed.endswith("\u2026"), "_short_md trims cleanly to <= n with ellipsis")
    fenced = "Intro\n\n```python\n" + "print('hello world')\n" * 20 + "```"
    tf = _short_md(fenced, 90)
    check(len(tf) <= 90 and tf.count("```") == 2 and tf.endswith("\n```\n\u2026"),
          f"_short_md closes unclosed code fence on truncation: {tf!r}")
    closed_ok = "```py\nx = 1\n```\n" + "a " * 50
    tc = _short_md(closed_ok, 40)
    check(len(tc) <= 40 and tc.count("```") == 2 and tc.endswith("\u2026") and not tc.endswith("\n```\n\u2026"),
          "_short_md does not add extra fence when already closed")

if fails:
    print(f"FAILED: {fails}", file=sys.stderr)
    sys.exit(1)
print("source rules & plugin: ALL PASSED")
PY
