package com.omarqaterge.hermesmobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.SystemClock;
import android.text.TextPaint;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Choreographer;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.function.DoubleConsumer;

/**
 * The island panel's drawn parts (docs/design/island-panel.md section 3): the colours, the frame clock every motion
 * runs on, the badge with its pulse, the spinner, the drawn check and cross, the send button, the pressed look of a
 * button, the scrolling parts, and for the Permission state the timer ring with its rolling number, the answer buttons
 * and the row they move in. Custom views drawing on a Canvas; no layout files, as in the rest of the app.
 */
final class IslandViews {
    private IslandViews() {}

    // ── colours (design 3, "Colours") ──
    static final int INK = 0xFF0B0D10, INK_TOP = 0xFF151A21, HAIRLINE = 0x17FFFFFF;
    static final int TEXT = 0xFFF2EFE8, DIM = 0xFF9AA1AB, FAINT = 0xFF5E6570;
    static final int GOLD = 0xFFD9A441, GOLD_INK = 0xFF1A1307, GREEN = 0xFF3DBE7A, AMBER = 0xFFE8912D, RED = 0xFFE5564B;
    static final int FILL = 0x12FFFFFF, FILL_PRESSED = 0x21FFFFFF, CODE = 0xFF07090C;
    static final int RED_WASH = 0x26E5564B, RED_TEXT = 0xFFFF8177, GREEN_WASH = 0x2B3DBE7A, GREEN_TEXT = 0xFF6FDCA0;
    /** The badge behind the icon (gold at 14 %), the grab line (white 16 %), the focused field's border (gold 55 %). */
    static final int GOLD_SOFT = 0x24D9A441, GRAB = 0x29FFFFFF, FOCUS = 0x8CD9A441;
    /** The task bar's to-do and dropped segments (white 12 %, 5 %), the sweep's track (white 10 %) and the light band
     *  crossing the current task (white 60 % at its middle). */
    static final int SEG_TODO = 0x1FFFFFFF, SEG_DROPPED = 0x0DFFFFFF, SWEEP_TRACK = 0x1AFFFFFF,
            SHIMMER = 0x99FFFFFF;
    /** The spinner's track: white 18 % on dark, gold ink 25 % on gold. */
    static final int SPIN_TRACK = 0x2EFFFFFF, SPIN_TRACK_GOLD = 0x401A1307;
    /** The timer's track (white 10 %), the command block's text and border (white 5 %). */
    static final int RING_TRACK = 0x1AFFFFFF, CODE_TEXT = 0xFFD7D3CA, CODE_EDGE = 0x0DFFFFFF;
    /** Header count chips and dashed queue preview cards. */
    static final int RED_CHIP_EDGE = 0x42E5564B, GOLD_CHIP_EDGE = 0x38D9A441, QUEUE_BG = 0x09FFFFFF, QUEUE_EDGE = 0x24FFFFFF;

    /** Each channel of a and b mixed by p, alpha too. */
    static int blend(int a, int b, double p) {
        double q = Math.max(0, Math.min(1, p));
        int r = 0;
        for (int sh = 0; sh <= 24; sh += 8) {
            int ca = (a >>> sh) & 255, cb = (b >>> sh) & 255;
            r |= ((int) Math.round(ca + (cb - ca) * q) & 255) << sh;
        }
        return r;
    }

    /** CSS brightness(1 + f): every colour channel times 1 + f, alpha kept. */
    static int brighten(int c, double f) {
        int r = c & 0xFF000000;
        for (int sh = 0; sh <= 16; sh += 8) r |= Math.min(255, (int) Math.round(((c >>> sh) & 255) * (1 + f))) << sh;
        return r;
    }

    static float dp(Context c, float v) {
        return v * c.getResources().getDisplayMetrics().density;
    }

    static float sp(Context c, float v) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, c.getResources().getDisplayMetrics());
    }

    /** The phone's sans font at a weight: exact on Android 9+, medium for 500 and up below it. */
    static Typeface weight(int w) {
        if (Build.VERSION.SDK_INT >= 28) return Typeface.create(Typeface.DEFAULT, w, false);
        return w >= 500 ? Typeface.create("sans-serif-medium", Typeface.NORMAL) : Typeface.DEFAULT;
    }

    /** A text in sp with its line height in sp (design 3, "Type"). */
    static TextView text(Context c, float size, float line, int weight, int colour) {
        return style(new TextView(c), size, line, weight, colour);
    }

    /** A text button that answers a permission request: ignores touches under another app's window, on Android 10+
     *  while one covers any part of the panel's window whenever {@link #strict} holds, and while {@link #hold} holds
     *  (reporting a swallowed press through {@link #onSwallow}). */
    static final class GuardedText extends TextView {
        final java.util.function.BooleanSupplier strict;
        java.util.function.BooleanSupplier hold;
        Runnable onSwallow;
        final IslandMotion.HeldKeys heldKeys = new IslandMotion.HeldKeys();

        GuardedText(Context c, java.util.function.BooleanSupplier strict) {
            super(c);
            this.strict = strict;
            setFilterTouchesWhenObscured(true);
        }

        @Override
        public boolean onFilterTouchEventForSecurity(MotionEvent e) {
            return !(strict.getAsBoolean() && partlyCovered(this, e)) && super.onFilterTouchEventForSecurity(e);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent e) {
            java.util.function.BooleanSupplier h = hold;
            if (h != null && h.getAsBoolean()) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN && onSwallow != null) onSwallow.run();
                return false;
            }
            return super.dispatchTouchEvent(e);
        }

        @Override
        public boolean dispatchKeyEvent(KeyEvent e) {
            java.util.function.BooleanSupplier h = hold;
            if (consumeHeldKey(heldKeys, e, h != null && h.getAsBoolean(), onSwallow)) return true;
            return super.dispatchKeyEvent(e);
        }
    }

    /** The same text for a button that answers a permission request: it ignores touches while another app's window
     *  covers it ({@code setFilterTouchesWhenObscured}), and on Android 10+ also while one covers any part of the
     *  panel's window whenever {@code strict} says so at the touch (an Allow that asks for no fingerprint). */
    static GuardedText guardedText(Context c, float size, float line, int weight, int colour, java.util.function.BooleanSupplier strict) {
        GuardedText t = new GuardedText(c, strict);
        style(t, size, line, weight, colour);
        return t;
    }

    /** Keys that activate a focused control on a keyboard, D-pad or switch device (never Back). */
    static boolean isActivationKey(int code) {
        return code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER
                || code == KeyEvent.KEYCODE_SPACE || code == KeyEvent.KEYCODE_DPAD_CENTER
                || code == KeyEvent.KEYCODE_BUTTON_A;
    }

    /** Filters activation keys through a {@link IslandMotion.HeldKeys} set for a held control or panel. */
    static boolean consumeHeldKey(IslandMotion.HeldKeys held, KeyEvent e, boolean holding, Runnable onSwallow) {
        int code = e.getKeyCode();
        if (!isActivationKey(code)) return false;
        int act = e.getAction();
        return held.onKey(code, act == KeyEvent.ACTION_DOWN, act == KeyEvent.ACTION_UP, e.getRepeatCount(), holding, onSwallow);
    }

    /** A guarded view's touch arrived while another app's window covered part of this window (Android 10+ says so;
     *  older Android only says when the touch itself passed through one, which setFilterTouchesWhenObscured drops). */
    static boolean partlyCovered(View v, MotionEvent e) {
        return v.getFilterTouchesWhenObscured() && Build.VERSION.SDK_INT >= 29
                && (e.getFlags() & MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED) != 0;
    }

    private static TextView style(TextView t, float size, float line, int weight, int colour) {
        Context c = t.getContext();
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        t.setTypeface(weight(weight));
        t.setTextColor(colour);
        t.setIncludeFontPadding(false);
        if (line > 0) {
            int px = Math.round(sp(c, line));
            if (Build.VERSION.SDK_INT >= 28) t.setLineHeight(px);
            else t.setLineSpacing(px - t.getPaint().getFontMetricsInt(null), 1f);
            t.setMinHeight(px);
        }
        return t;
    }

    static GradientDrawable round(int colour, float radiusPx) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(colour);
        g.setCornerRadius(radiusPx);
        return g;
    }

    /** Tabular pill chip for header counts (e.g. "1 of 2", "1 of 2 pending"). */
    static TextView chip(Context c, String text, int bg, int edge, int fg) {
        TextView t = text(c, 11, 14, 600, fg);
        t.setSingleLine(true);
        t.setFontFeatureSettings("tnum");
        int px = Math.round(dp(c, 7)), py = Math.round(dp(c, 2.5f));
        t.setPadding(px, py, px, py);
        GradientDrawable g = round(bg, dp(c, 7));
        g.setStroke(Math.max(1, Math.round(dp(c, 1))), edge);
        t.setBackground(g);
        t.setText(text == null ? "" : text);
        return t;
    }

    /** Dashed-border preview strip for the next queued permission or pending question. */
    static LinearLayout queueCard(Context c, String label, String preview, boolean mono) {
        LinearLayout card = new LinearLayout(c);
        card.setOrientation(LinearLayout.VERTICAL);
        int px = Math.round(dp(c, 12)), py = Math.round(dp(c, 9));
        card.setPadding(px, py, px, py);
        GradientDrawable g = round(QUEUE_BG, dp(c, 12));
        g.setStroke(Math.max(1, Math.round(dp(c, 1))), QUEUE_EDGE, dp(c, 4), dp(c, 3));
        card.setBackground(g);
        card.setClickable(true);
        card.setFocusable(true);
        card.setFilterTouchesWhenObscured(true);
        LinearLayout top = new LinearLayout(c);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView lbl = text(c, 11, 14, 600, DIM);
        lbl.setSingleLine(true);
        lbl.setLetterSpacing(0.02f);
        lbl.setTag("queue_label");
        lbl.setText(label == null ? "" : label);
        top.addView(lbl, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView chev = text(c, 13, 14, 500, FAINT);
        chev.setText("\u203a");
        chev.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        top.addView(chev);
        card.addView(top);
        TextView pre = text(c, mono ? 12 : 13, mono ? 16 : 18, 400, mono ? CODE_TEXT : TEXT);
        if (mono) pre.setTypeface(Typeface.MONOSPACE);
        pre.setSingleLine(true);
        pre.setEllipsize(TextUtils.TruncateAt.END);
        pre.setTag("queue_preview");
        pre.setText(preview == null ? "" : preview);
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        plp.topMargin = Math.round(dp(c, 3));
        card.addView(pre, plp);
        return card;
    }

    /** Updates the label, preview text and monospace style of a {@link #queueCard}. */
    static void setQueueCard(LinearLayout card, String label, String preview, boolean mono) {
        if (card == null) return;
        TextView lbl = card.findViewWithTag("queue_label");
        if (lbl != null && label != null) lbl.setText(label);
        TextView pre = card.findViewWithTag("queue_preview");
        if (pre != null) {
            Context c = card.getContext();
            pre.setTextSize(TypedValue.COMPLEX_UNIT_SP, mono ? 12 : 13);
            pre.setTypeface(mono ? Typeface.MONOSPACE : weight(400));
            pre.setTextColor(mono ? CODE_TEXT : TEXT);
            pre.setText(preview == null ? "" : preview);
        }
    }

    /** Subtle 34 dp rounded-10 dp icon button with obscured-touch filtering. */
    static View iconBtn(Context c, Drawable icon, String contentDesc) {
        ImageView b = new ImageView(c);
        int pad = Math.round(dp(c, 8));
        b.setPadding(pad, pad, pad, pad);
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        b.setImageDrawable(icon);
        b.setBackground(round(FILL, dp(c, 10)));
        b.setClickable(true);
        b.setFocusable(true);
        b.setFilterTouchesWhenObscured(true);
        b.setContentDescription(contentDesc);
        return b;
    }

    /** Minimal Canvas-drawn vector icons (no emojis, no extra XML drawables) for Done and pager controls. */
    static final class VectorIcon extends Drawable {
        static final int COPY = 0, SPEAKER = 1, STOP_AUDIO = 2, CHEV_LEFT = 3, CHEV_RIGHT = 4;
        final int kind;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);

        VectorIcon(int kind, int color) {
            this.kind = kind;
            p.setColor(color);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeJoin(Paint.Join.ROUND);
        }

        void setColor(int color) {
            if (p.getColor() == color) return;
            p.setColor(color);
            invalidateSelf();
        }

        @Override
        public void draw(Canvas c) {
            android.graphics.Rect b = getBounds();
            float w = b.width(), h = b.height(), s = Math.min(w, h);
            if (s <= 0) return;
            float ox = b.left + (w - s) / 2f, oy = b.top + (h - s) / 2f;
            p.setStrokeWidth(Math.max(1.5f, s * 0.11f));
            if (kind == COPY) {
                p.setStyle(Paint.Style.STROKE);
                float r = s * 0.12f;
                c.drawRoundRect(ox + s * 0.34f, oy + s * 0.30f, ox + s * 0.86f, oy + s * 0.86f, r, r, p);
                Path back = new Path();
                back.moveTo(ox + s * 0.24f, oy + s * 0.68f);
                back.lineTo(ox + s * 0.16f, oy + s * 0.68f);
                back.quadTo(ox + s * 0.12f, oy + s * 0.68f, ox + s * 0.12f, oy + s * 0.62f);
                back.lineTo(ox + s * 0.12f, oy + s * 0.18f);
                back.quadTo(ox + s * 0.12f, oy + s * 0.12f, ox + s * 0.18f, oy + s * 0.12f);
                back.lineTo(ox + s * 0.62f, oy + s * 0.12f);
                back.quadTo(ox + s * 0.68f, oy + s * 0.12f, ox + s * 0.68f, oy + s * 0.18f);
                back.lineTo(ox + s * 0.68f, oy + s * 0.22f);
                c.drawPath(back, p);
            } else if (kind == SPEAKER) {
                p.setStyle(Paint.Style.STROKE);
                Path cone = new Path();
                cone.moveTo(ox + s * 0.14f, oy + s * 0.38f);
                cone.lineTo(ox + s * 0.32f, oy + s * 0.38f);
                cone.lineTo(ox + s * 0.54f, oy + s * 0.20f);
                cone.lineTo(ox + s * 0.54f, oy + s * 0.80f);
                cone.lineTo(ox + s * 0.32f, oy + s * 0.62f);
                cone.lineTo(ox + s * 0.14f, oy + s * 0.62f);
                cone.close();
                c.drawPath(cone, p);
                c.drawArc(ox + s * 0.56f, oy + s * 0.34f, ox + s * 0.78f, oy + s * 0.66f, -45, 90, false, p);
                c.drawArc(ox + s * 0.62f, oy + s * 0.22f, ox + s * 0.92f, oy + s * 0.78f, -48, 96, false, p);
            } else if (kind == STOP_AUDIO) {
                p.setStyle(Paint.Style.FILL);
                float r = s * 0.16f;
                c.drawRoundRect(ox + s * 0.24f, oy + s * 0.24f, ox + s * 0.76f, oy + s * 0.76f, r, r, p);
            } else if (kind == CHEV_LEFT || kind == CHEV_RIGHT) {
                p.setStyle(Paint.Style.STROKE);
                Path ch = new Path();
                float x0 = kind == CHEV_LEFT ? ox + s * 0.62f : ox + s * 0.38f;
                float x1 = kind == CHEV_LEFT ? ox + s * 0.36f : ox + s * 0.64f;
                ch.moveTo(x0, oy + s * 0.24f);
                ch.lineTo(x1, oy + s * 0.50f);
                ch.lineTo(x0, oy + s * 0.76f);
                c.drawPath(ch, p);
            }
        }

        @Override public void setAlpha(int alpha) { p.setAlpha(alpha); invalidateSelf(); }
        @Override public void setColorFilter(ColorFilter cf) { p.setColorFilter(cf); invalidateSelf(); }
        @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
    }

    // ── the frame clock ──

    /**
     * Runs every motion of the panel on Choreographer frame time, so it is right at 60, 90 and 120 Hz. It posts a
     * frame only while a step runs, and {@link #stopAll} (the panel hidden) ends every step at once: nothing ticks
     * once the panel is gone.
     */
    static final class Ticker implements Choreographer.FrameCallback {
        /** One running motion: called each frame with the milliseconds since its first frame; false when it is over. */
        interface Step {
            boolean frame(double ms);
        }

        /** A running step, to stop early. */
        static final class Handle {
            final Step step;
            final double minStepMs;
            double start = -1;
            double lastStepMs = -1e9;
            boolean dead;
            /** A tween or spring, which has an end to jump to ({@link #finishAll}); a step added by hand has none. */
            boolean ends;

            Handle(Step s) {
                this(s, 0);
            }

            Handle(Step s, double minStepMs) {
                step = s;
                this.minStepMs = minStepMs;
            }

            void cancel() {
                dead = true;
            }
        }

        /** Ambient Progress ornament pacing (~30 fps via postFrameCallbackDelayed; interactive springs stay native). */
        static final double AMBIENT_STEP_MS = 31.0;

        private final ArrayList<Handle> live = new ArrayList<>();
        private final ArrayList<Handle> snap = new ArrayList<>();
        private boolean posted;
        private boolean postedDelayed;

        Handle add(Step s) {
            return add(s, 0);
        }

        /** Like {@link #add}, but paces Choreographer wakeups via postFrameCallbackDelayed to at most {@code minStepMs}. */
        Handle addPaced(double minStepMs, Step s) {
            return add(s, minStepMs);
        }

        private Handle add(Step s, double minStepMs) {
            Handle h = new Handle(s, minStepMs);
            live.add(h);
            if (minStepMs <= 0 && posted && postedDelayed) {
                // An interactive spring/tween arrived while only a delayed ambient frame was scheduled: run on next vsync.
                Choreographer.getInstance().removeFrameCallback(this);
                postedDelayed = false;
                Choreographer.getInstance().postFrameCallback(this);
            } else if (!posted) {
                posted = true;
                postedDelayed = false;
                Choreographer.getInstance().postFrameCallback(this);
            }
            return h;
        }

        /** A curve from 0 to 1 over {@code ms} after {@code delay}; {@code on} gets the curve's value each frame. */
        Handle tween(long delay, long ms, IslandMotion.Curve curve, DoubleConsumer on, Runnable done) {
            Handle h = add(t -> {
                if (t < delay) return true;
                double p = ms <= 0 ? 1 : Math.min(1, (t - delay) / ms);
                on.accept(curve.at(p));
                if (p < 1) return true;
                if (done != null) done.run();
                return false;
            });
            h.ends = true;
            return h;
        }

        /** A spring from {@code from} to {@code to}; with reduced motion it jumps to the end. */
        Handle spring(IslandMotion.Spring s, double from, double to, boolean reduced, DoubleConsumer on, Runnable done) {
            if (reduced) {
                on.accept(to);
                if (done != null) done.run();
                return new Handle(t -> false);
            }
            Handle h = add(t -> {
                double sec = t / 1000.0;
                if (s.done(sec)) {
                    on.accept(to);
                    if (done != null) done.run();
                    return false;
                }
                on.accept(s.at(from, to, sec));
                return true;
            });
            h.ends = true;
            return h;
        }

        /** Every tween and spring jumps to its end, its {@code done} included (one that starts another is ended too, a
         *  few rounds deep), then everything stops: what was moving is left where it was going, not halfway. Steps with
         *  no end (the timer, a spinner) just stop. */
        void finishAll() {
            for (int round = 0; round < FINISH_ROUNDS && !live.isEmpty(); round++) {
                ArrayList<Handle> now = new ArrayList<>(live);
                live.clear();
                for (Handle h : now) {
                    if (h.dead || !h.ends) continue;
                    h.dead = true;
                    h.step.frame(Double.MAX_VALUE);
                }
            }
            stopAll();
        }

        static final int FINISH_ROUNDS = 8;

        void stopAll() {
            for (Handle h : live) h.dead = true;
            live.clear();
            if (posted) Choreographer.getInstance().removeFrameCallback(this);
            posted = false;
            postedDelayed = false;
        }

        @Override
        public void doFrame(long frameTimeNanos) {
            posted = false;
            postedDelayed = false;
            double now = frameTimeNanos / 1e6;
            // A step may add steps while it runs: walk a reusable scratch copy (zero per-frame allocations).
            snap.clear();
            snap.addAll(live);
            for (int i = 0, n = snap.size(); i < n; i++) {
                Handle h = snap.get(i);
                if (h.dead) continue;
                if (h.start < 0) h.start = now;
                double elapsed = now - h.start;
                if (h.minStepMs > 0 && elapsed - h.lastStepMs < h.minStepMs) continue;
                h.lastStepMs = elapsed;
                if (!h.step.frame(elapsed)) h.dead = true;
            }
            snap.clear();
            double minWait = Double.POSITIVE_INFINITY;
            for (int i = live.size() - 1; i >= 0; i--) {
                Handle h = live.get(i);
                if (h.dead) {
                    live.remove(i);
                    continue;
                }
                if (h.minStepMs <= 0 || h.start < 0) {
                    minWait = 0;
                } else {
                    double wait = h.minStepMs - ((now - h.start) - h.lastStepMs);
                    if (wait < minWait) minWait = wait;
                }
            }
            if (!live.isEmpty() && !posted) {
                posted = true;
                if (minWait <= 4.0 || !Double.isFinite(minWait)) {
                    postedDelayed = false;
                    Choreographer.getInstance().postFrameCallback(this);
                } else {
                    postedDelayed = true;
                    Choreographer.getInstance().postFrameCallbackDelayed(this, Math.max(1L, Math.round(minWait - 2.0)));
                }
            }
        }
    }

    // ── the badge (design 3, "Header"; 5.2) ──

    /** The 40 dp round badge: gold at 14 % with the icon in gold, and the Question state's ring pulsing outward. The
     *  view is 64 dp so the ring (to 155 %) draws inside it; the header gives it -12 dp margins. The Progress state adds
     *  the turning arc around it ({@link #spinArc}); the Done state is the green badge with its check ({@link #done}). */
    static final class Badge extends View {
        static final float SIZE_DP = 64, ORB_DP = 40, ICON_DP = 21, CHECK_DP = 22;
        final Drawable icon;
        final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), ring = new Paint(Paint.ANTI_ALIAS_FLAG),
                arc = new Paint(Paint.ANTI_ALIAS_FLAG);
        /** The ring's size (1 = the badge) and opacity; opacity 0 = no ring. */
        float ringScale = 1, ringAlpha = 0;
        /** The turning arc is drawn, turned this far (0..1); the orb's size (the Done pop); the check drawn so far
         *  (below 0: no check). */
        boolean arcOn;
        double arcTurn, check = -1;
        final float density;
        float orbScale = 1;
        int checkColour = GREEN;

        Badge(Context c, Drawable icon) {
            super(c);
            this.density = c.getResources().getDisplayMetrics().density;
            this.icon = icon;
            fill.setColor(GOLD_SOFT);
            ring.setStyle(Paint.Style.STROKE);
            ring.setColor(GOLD);
            arc.setStyle(Paint.Style.STROKE);
            arc.setStrokeWidth(dp(c, IslandMotion.ARC_STROKE_DP));
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        /** The Done badge: the green wash with a check, no icon. */
        static Badge done(Context c) {
            Badge b = new Badge(c, null);
            b.fill.setColor(GREEN_WASH); // the design's green wash (17 %)
            b.ring.setColor(GREEN);
            b.check = 0;
            return b;
        }

        /** Pulses the ring three times (1.6 s each, to 155 %, fading) and stops; nothing with reduced motion. */
        Ticker.Handle pulse(Ticker t, boolean reduced) {
            if (reduced) return null;
            long total = IslandMotion.PULSE_MS * IslandMotion.PULSE_TIMES;
            return t.add(ms -> {
                if (ms >= total) {
                    ringAlpha = 0;
                    invalidate();
                    return false;
                }
                double p = IslandMotion.PULSE.at((ms % IslandMotion.PULSE_MS) / (double) IslandMotion.PULSE_MS);
                ringScale = (float) (1 + (IslandMotion.PULSE_SCALE - 1) * p);
                ringAlpha = (float) (IslandMotion.PULSE_FROM_ALPHA * (1 - p));
                invalidate();
                return true;
            });
        }

        /** The Progress state's arc: one turn every 1.4 s while the panel is on screen; with reduced motion a still
         *  ring (null: nothing runs). */
        Ticker.Handle spinArc(Ticker t, boolean reduced) {
            arcOn = true;
            invalidate();
            if (reduced) return null;
            return t.addPaced(Ticker.AMBIENT_STEP_MS, ms -> {
                arcTurn = (ms % IslandMotion.ARC_TURN_MS) / (double) IslandMotion.ARC_TURN_MS;
                invalidate();
                return true;
            });
        }

        /** The Done badge arriving: it pops in from 60 % (380 ms on back), its check draws itself (300 ms), one green
         *  ring expands to 160 % and fades (520 ms). With reduced motion the check is drawn in 120 ms, nothing else. */
        void doneIn(Ticker t, boolean reduced) {
            if (reduced) {
                t.tween(0, IslandMotion.reduced(IslandMotion.DONE_CHECK_MS), IslandMotion.STANDARD, v -> { check = v; invalidate(); }, null);
                return;
            }
            orbScale = IslandMotion.DONE_POP_FROM;
            t.tween(IslandMotion.DONE_POP_DELAY_MS, IslandMotion.DONE_POP_MS, IslandMotion.BACK, v -> {
                orbScale = (float) (IslandMotion.DONE_POP_FROM + (1 - IslandMotion.DONE_POP_FROM) * v);
                invalidate();
            }, null);
            t.tween(IslandMotion.DONE_CHECK_DELAY_MS, IslandMotion.DONE_CHECK_MS, IslandMotion.STANDARD, v -> { check = v; invalidate(); }, null);
            t.tween(IslandMotion.DONE_RING_DELAY_MS, IslandMotion.DONE_RING_MS, IslandMotion.OUT, v -> {
                ringScale = (float) (1 + (IslandMotion.DONE_RING_SCALE - 1) * v);
                ringAlpha = (float) (IslandMotion.DONE_RING_FROM_ALPHA * (1 - v));
                invalidate();
            }, () -> { ringAlpha = 0; invalidate(); });
        }

        @Override
        protected void onSizeChanged(int w, int h, int ow, int oh) {
            super.onSizeChanged(w, h, ow, oh);
            // The prototype's conic gradient: nothing over the first 22 % of the circle, then gold fading in to its head.
            int clear = GOLD & 0x00FFFFFF;
            arc.setShader(new android.graphics.SweepGradient(w / 2f, h / 2f, new int[]{clear, clear, GOLD},
                    new float[]{0, IslandMotion.ARC_GAP, 1}));
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, r = ORB_DP * density / 2f;
            int save = c.save();
            c.scale(orbScale, orbScale, cx, cy);
            c.drawCircle(cx, cy, r, fill);
            if (icon != null) {
                int half = Math.round(ICON_DP * density / 2f);
                icon.setBounds(Math.round(cx) - half, Math.round(cy) - half, Math.round(cx) + half, Math.round(cy) + half);
                icon.draw(c);
            }
            if (check >= 0) drawStroke(c, CHECK_PATH, cx, cy, CHECK_DP * density, 2.4f, checkColour, check);
            c.restoreToCount(save);
            if (arcOn) {
                float w = arc.getStrokeWidth(), ar = IslandMotion.ARC_OUTER_DP * density - w / 2f;
                int s2 = c.save();
                c.rotate((float) (-90 + 360 * arcTurn), cx, cy);
                c.drawCircle(cx, cy, ar, arc);
                c.restoreToCount(s2);
            }
            if (ringAlpha > 0) {
                float w = 2f * density;
                ring.setStrokeWidth(w * ringScale);
                ring.setAlpha(Math.round(255 * ringAlpha));
                c.drawCircle(cx, cy, (r - w / 2f) * ringScale, ring);
            }
        }
    }

    // ── the spinner and the drawn check ──

    /** Drawing is on the main thread only: one paint, rect, path and PathMeasure for every spinner and stroke. */
    private static final Paint LINE = new Paint(Paint.ANTI_ALIAS_FLAG);
    private static final RectF OVAL = new RectF();
    private static final Path PART = new Path();
    private static final PathMeasure MEASURE = new PathMeasure();

    /** The spinner: a 16 dp ring, 2 dp, with its top quarter in the head colour, turned by {@code turn} (0..1). */
    static void drawSpinner(Canvas c, Context ctx, float cx, float cy, int track, int head, double turn) {
        drawSpinner(c, ctx.getResources().getDisplayMetrics().density, cx, cy, track, head, turn);
    }

    static void drawSpinner(Canvas c, float density, float cx, float cy, int track, int head, double turn) {
        float s = IslandMotion.SPINNER_DP * density, w = 2f * density, r = (s - w) / 2f;
        LINE.setStyle(Paint.Style.STROKE);
        LINE.setStrokeCap(Paint.Cap.BUTT);
        LINE.setStrokeWidth(w);
        LINE.setColor(track);
        c.drawCircle(cx, cy, r, LINE);
        LINE.setColor(head);
        OVAL.set(cx - r, cy - r, cx + r, cy + r);
        c.drawArc(OVAL, (float) (-135 + 360 * turn), 90, false, LINE);
    }

    /** The check, in a 24-unit box: M5 12.6 l4.6 4.6 L19 7.6. */
    static final Path CHECK_PATH = checkPath(), ARROW_PATH = arrowPath();

    static Path checkPath() {
        Path p = new Path();
        p.moveTo(5, 12.6f);
        p.lineTo(9.6f, 17.2f);
        p.lineTo(19, 7.6f);
        return p;
    }

    /** The send arrow, in a 24-unit box: M12 19V5 M5.5 11.5 L12 5 l6.5 6.5. */
    static Path arrowPath() {
        Path p = new Path();
        p.moveTo(12, 19);
        p.lineTo(12, 5);
        p.moveTo(5.5f, 11.5f);
        p.lineTo(12, 5);
        p.lineTo(18.5f, 11.5f);
        return p;
    }

    /** The cross, in a 24-unit box: M7 7 L17 17 M17 7 L7 17. */
    static final Path CROSS_PATH = crossPath();

    static Path crossPath() {
        Path p = new Path();
        p.moveTo(7, 7);
        p.lineTo(17, 17);
        p.moveTo(17, 7);
        p.lineTo(7, 17);
        return p;
    }

    /** The fingerprint before "Allow once" when the fingerprint is needed, in a 24-unit box (the prototype's FINGER:
     *  four strokes, its SVG arcs written as arcs of their circles). */
    static final Path FINGER_PATH = fingerPath();

    static Path fingerPath() {
        Path p = new Path();
        p.moveTo(7, 11); // M7 11 a5 5 0 0 1 10 0 v2
        p.arcTo(new RectF(7, 6, 17, 16), 180, 180, false);
        p.lineTo(17, 13);
        p.moveTo(9.6f, 20); // M9.6 20 c.8-2 1-4 1-7 a1.4 1.4 0 0 1 2.8 0 c0 3-.3 5.5-1.2 8
        p.rCubicTo(0.8f, -2, 1, -4, 1, -7);
        p.arcTo(new RectF(10.6f, 11.6f, 13.4f, 14.4f), 180, 180, false);
        p.rCubicTo(0, 3, -0.3f, 5.5f, -1.2f, 8);
        p.moveTo(4.8f, 15); // M4.8 15 c.5-1.5.6-3 .6-4 a6.6 6.6 0 0 1 11.2-4.7 (its circle is centred at 12, 11)
        p.rCubicTo(0.5f, -1.5f, 0.6f, -3, 0.6f, -4);
        p.arcTo(new RectF(5.4f, 4.43f, 18.6f, 17.63f), 180, 134.2f, false);
        p.moveTo(18.6f, 12); // M18.6 12 c0 3-.3 5-1 7
        p.rCubicTo(0, 3, -0.3f, 5, -1, 7);
        return p;
    }

    private static final float CHECK_LEN = pathLength(CHECK_PATH);
    private static final float ARROW_LEN = pathLength(ARROW_PATH);
    private static final float CROSS_LEN = pathLength(CROSS_PATH);
    private static final float FINGER_LEN = pathLength(FINGER_PATH);

    private static float pathLength(Path p) {
        PathMeasure m = new PathMeasure(p, false);
        float total = 0;
        do total += m.getLength(); while (m.nextContour());
        return total;
    }

    /** Draws {@code path} (24-unit box) into a box of {@code boxPx} centred at cx, cy, drawn from its start as far as
     *  {@code drawn} (0..1) of its whole length, one contour after the other (1 draws the whole path). */
    static void drawStroke(Canvas c, Path path, float cx, float cy, float boxPx, float widthUnits, int colour, double drawn) {
        if (drawn <= 0) return;
        Path part = path;
        if (drawn < 1) {
            PART.reset();
            float total;
            if (path == CHECK_PATH) total = CHECK_LEN;
            else if (path == ARROW_PATH) total = ARROW_LEN;
            else if (path == CROSS_PATH) total = CROSS_LEN;
            else if (path == FINGER_PATH) total = FINGER_LEN;
            else {
                MEASURE.setPath(path, false);
                total = 0;
                do total += MEASURE.getLength(); while (MEASURE.nextContour());
            }
            MEASURE.setPath(path, false);
            float want = (float) (total * drawn);
            do {
                float len = MEASURE.getLength();
                if (want <= 0) break;
                MEASURE.getSegment(0, Math.min(len, want), PART, true);
                want -= len;
            } while (MEASURE.nextContour());
            part = PART;
        }
        LINE.setStyle(Paint.Style.STROKE);
        LINE.setStrokeCap(Paint.Cap.ROUND);
        LINE.setStrokeJoin(Paint.Join.ROUND);
        LINE.setStrokeWidth(widthUnits);
        LINE.setColor(colour);
        int save = c.save();
        float k = boxPx / 24f;
        c.translate(cx - boxPx / 2f, cy - boxPx / 2f);
        c.scale(k, k);
        c.drawPath(part, LINE);
        c.restoreToCount(save);
    }

    /** The mark at a choice's right end: nothing, the spinner, then the check drawn in (gold ink, on the gold choice). */
    static final class Mark extends View {
        static final int NONE = 0, SPIN = 1, CHECK = 2;
        final float density;
        int mode = NONE;
        double turn, drawn;
        Ticker.Handle spin;

        Mark(Context c) {
            super(c);
            density = c.getResources().getDisplayMetrics().density;
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        void spin(Ticker t, boolean reduced) {
            mode = SPIN;
            invalidate();
            if (!reduced) spin = t.add(ms -> {
                if (mode != SPIN) return false;
                turn = (ms % IslandMotion.SPINNER_TURN_MS) / (double) IslandMotion.SPINNER_TURN_MS;
                invalidate();
                return true;
            });
        }

        void check(Ticker t, boolean reduced) {
            mode = CHECK;
            if (spin != null) spin.cancel();
            t.tween(0, reduced ? IslandMotion.reduced(IslandMotion.STROKE_MS) : IslandMotion.STROKE_MS, IslandMotion.STANDARD,
                    v -> { drawn = v; invalidate(); }, null);
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f;
            if (mode == SPIN) drawSpinner(c, density, cx, cy, SPIN_TRACK_GOLD, GOLD_INK, turn);
            else if (mode == CHECK) drawStroke(c, CHECK_PATH, cx, cy, Math.min(getWidth(), getHeight()), 2.6f, GOLD_INK, drawn);
        }
    }

    /** The round 40 dp send button inside the answer field: quiet while empty, gold with a dark arrow once there is
     *  text; then the spinner, then the check. */
    static final class SendButton extends View {
        final Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        final float density;
        /** 0 = empty (quiet), 1 = text (gold). */
        double on;
        int mode = Mark.NONE;
        double turn, drawn;
        Ticker.Handle fade, spin;

        SendButton(Context c) {
            super(c);
            density = c.getResources().getDisplayMetrics().density;
            setContentDescription(IslandState.SEND);
        }

        void setOn(boolean has, Ticker t, boolean reduced) {
            double to = has ? 1 : 0;
            if (fade != null) fade.cancel();
            double from = on;
            if (from == to) return;
            fade = t.tween(0, reduced ? IslandMotion.reduced(160) : 160, IslandMotion.LINEAR, v -> {
                on = from + (to - from) * v;
                invalidate();
            }, null);
        }

        void spin(Ticker t, boolean reduced) {
            mode = Mark.SPIN;
            invalidate();
            if (!reduced) spin = t.add(ms -> {
                if (mode != Mark.SPIN) return false;
                turn = (ms % IslandMotion.SPINNER_TURN_MS) / (double) IslandMotion.SPINNER_TURN_MS;
                invalidate();
                return true;
            });
        }

        void check(Ticker t, boolean reduced) {
            mode = Mark.CHECK;
            if (spin != null) spin.cancel();
            t.tween(0, reduced ? IslandMotion.reduced(IslandMotion.STROKE_MS) : IslandMotion.STROKE_MS, IslandMotion.STANDARD,
                    v -> { drawn = v; invalidate(); }, null);
        }

        /** Back to the arrow (a failed send). */
        void reset() {
            mode = Mark.NONE;
            if (spin != null) spin.cancel();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f;
            bg.setColor(blend(FILL_PRESSED, GOLD, on));
            c.drawCircle(cx, cy, Math.min(getWidth(), getHeight()) / 2f, bg);
            float box = 20f * density;
            if (mode == Mark.SPIN) drawSpinner(c, density, cx, cy, SPIN_TRACK_GOLD, GOLD_INK, turn);
            else if (mode == Mark.CHECK) drawStroke(c, CHECK_PATH, cx, cy, box, 2.4f, GOLD_INK, drawn);
            else drawStroke(c, ARROW_PATH, cx, cy, box, 2.4f, blend(FAINT, GOLD_INK, on), 1);
        }
    }

    // ── the Permission state (design 5.1) ──

    /**
     * A number whose changed digits roll (design 4, "Small parts"): the new digit rolls in over 240 ms on out from 60 %
     * of a line away, the old one rolls out the other way in 180 ms on in; only the digits that changed move, and with
     * reduced motion nothing rolls. {@code dir} -1 counts down (rolls downward), 1 counts up. Drawn by its host view.
     */
    static final class Roll {
        final View host;
        String text = "";
        /** -1 counts down (the digits roll downward), 1 counts up. */
        int dir = -1;
        /** Per character: how far the new one has arrived (1 = in place) and the old one has left (1 = gone). */
        double[] in = new double[0], out = new double[0];
        char[] ghost = new char[0];

        Roll(View host) {
            this.host = host;
        }

        void set(String t, int dir, Ticker ticker, boolean reduced) {
            if (t == null) t = "";
            if (t.equals(text)) return;
            String old = text;
            text = t;
            this.dir = dir;
            int n = t.length();
            double[] ni = new double[n], no = new double[n];
            char[] ng = new char[n];
            java.util.Arrays.fill(ni, 1);
            java.util.Arrays.fill(no, 1);
            boolean same = old.length() == n;
            for (int i = 0; i < n; i++) {
                char oc = same ? old.charAt(i) : 0;
                if (old.isEmpty() || oc == t.charAt(i) || reduced) continue;
                ni[i] = 0;
                final int k = i;
                ticker.tween(0, IslandMotion.ROLL_IN_MS, IslandMotion.OUT, v -> { ni[k] = v; host.invalidate(); }, null);
                if (same) {
                    ng[i] = oc;
                    no[i] = 0;
                    ticker.tween(0, IslandMotion.ROLL_OUT_MS, IslandMotion.IN, v -> { no[k] = v; host.invalidate(); }, null);
                }
            }
            in = ni;
            out = no;
            ghost = ng;
            host.invalidate();
        }

        /** Draws the number centred on cx with its baseline at y, in paint's colour. */
        void draw(Canvas c, TextPaint p, float cx, float y) {
            float w = p.measureText(text), x0 = cx - w / 2f, line = p.getFontSpacing();
            int base = p.getAlpha();
            for (int i = 0; i < text.length(); i++) {
                float x = x0 + p.measureText(text, 0, i);
                double vi = i < in.length ? in[i] : 1, vo = i < out.length ? out[i] : 1;
                if (vo < 1 && i < ghost.length && ghost[i] != 0) {
                    p.setAlpha((int) Math.round(base * (1 - vo)));
                    c.drawText(ghost, i, 1, x, (float) (y - IslandMotion.ROLL_FROM * line * dir * vo), p);
                }
                p.setAlpha((int) Math.round(base * vi));
                c.drawText(text, i, i + 1, x, (float) (y + IslandMotion.ROLL_FROM * line * dir * (1 - vi)), p);
            }
            p.setAlpha(base);
        }
    }

    /** The timer: a 44 dp ring, 3 dp thick with round ends, on a white 10 % track, draining clockwise from the top as the
     *  share of time left falls, with the seconds left inside (a rolling number). The panel sets it every frame. */
    static final class TimerRing extends View {
        final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG), arc = new Paint(Paint.ANTI_ALIAS_FLAG);
        final TextPaint num = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        final RectF oval = new RectF();
        final Paint.FontMetrics fm = new Paint.FontMetrics();
        final Roll roll = new Roll(this);
        /** The share of time left (1 = full) and the ring's colour. */
        double frac = 1;
        int colour = GOLD;
        /** The number takes the ring's colour (below a fifth). */
        boolean redNumber;

        TimerRing(Context c) {
            super(c);
            float w = dp(c, IslandMotion.TIMER_STROKE_DP);
            track.setStyle(Paint.Style.STROKE);
            track.setStrokeWidth(w);
            track.setColor(RING_TRACK);
            arc.setStyle(Paint.Style.STROKE);
            arc.setStrokeWidth(w);
            arc.setStrokeCap(Paint.Cap.ROUND);
            num.setTextSize(sp(c, 15));
            num.setTypeface(weight(600));
            num.setFontFeatureSettings("tnum");
            num.setColor(TEXT);
        }

        void set(double frac, int colour, boolean redNumber) {
            if (frac == this.frac && colour == this.colour && redNumber == this.redNumber) return;
            this.frac = frac;
            this.colour = colour;
            this.redNumber = redNumber;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f;
            // The prototype's ring: r 19 in a 44 box with a 3 wide stroke, so 0.5 dp of room outside it.
            float r = Math.min(getWidth(), getHeight()) / 2f * (19f / 22f);
            c.drawCircle(cx, cy, r, track);
            oval.set(cx - r, cy - r, cx + r, cy + r);
            arc.setColor(colour);
            if (frac > 0) c.drawArc(oval, -90, (float) (360 * Math.max(0, Math.min(1, frac))), false, arc);
            num.setColor(redNumber ? colour : TEXT);
            num.getFontMetrics(fm);
            roll.draw(c, num, cx, cy - (fm.ascent + fm.descent) / 2f);
        }
    }

    /**
     * One answer button (design 3, "Layout": 50 dp high, corners 17): its fill and label colour, an icon before the
     * label (the fingerprint, the spinner, or a check or cross drawn in), the label, which can arrive from the left.
     * Laid out by its {@link ButtonRow} at the span it moves to; drawn on a Canvas with no ripple. Read out as a button
     * with its label.
     */
    static final class Pill extends View {
        static final int NO_ICON = 0, FINGER = 1, SPIN = 2, CHECK = 3, CROSS = 4, SQUARE = 5;
        final TextPaint label = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF box = new RectF();
        final Paint.FontMetrics fm = new Paint.FontMetrics();
        final float density;
        CharSequence shownText = "";
        float shownWidth = 0;
        float lastRoom = -1;
        String lastRaw = null;
        String text = "";
        int bg, fg, icon;
        /** The check or cross drawn so far, the spinner's turn, the press (0 up, 1 down: brightens 12 %). */
        double drawn = 1, turn, press;
        float labelAlpha = 1, labelDx;
        /** The span it is moving from and to (ButtonRow.LEFT, RIGHT, FULL), and how far (curve value; may overshoot). */
        int from, to;
        double k = 1;
        Ticker.Handle colourRun, spinRun, markRun, moveRun;
        /** Asked at each touch: true while this button is an Allow that asks for no fingerprint, when a touch is also
         *  refused while another app covers any part of the window (Android 10+). Null for every other button (Deny,
         *  Review in Hermux, Open chat), which still refuses a touch that passes through another app's window. */
        java.util.function.BooleanSupplier strict;
        /** Asked at each touch: true while Allow is held after a change in place or while fading back in; a swallowed
         *  press notifies {@link #onSwallow} so the hold extends briefly. */
        java.util.function.BooleanSupplier hold;
        Runnable onSwallow;
        final IslandMotion.HeldKeys heldKeys = new IslandMotion.HeldKeys();

        Pill(Context c, String text, int bg, int fg, int icon, int span) {
            super(c);
            density = c.getResources().getDisplayMetrics().density;
            label.setTextSize(sp(c, 15));
            label.setTypeface(weight(600));
            this.bg = bg;
            this.fg = fg;
            this.icon = icon;
            from = to = span;
            setText(text);
            setFocusable(true);
            setClickable(true);
        }

        @Override
        public CharSequence getAccessibilityClassName() {
            return android.widget.Button.class.getName();
        }

        /** With setFilterTouchesWhenObscured on (every answer button) a touch through another app's window is refused;
         *  while {@link #strict} holds, also any touch while another app covers part of the window (Android 10+). */
        @Override
        public boolean onFilterTouchEventForSecurity(MotionEvent e) {
            java.util.function.BooleanSupplier s = strict;
            return !(s != null && s.getAsBoolean() && partlyCovered(this, e)) && super.onFilterTouchEventForSecurity(e);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent e) {
            java.util.function.BooleanSupplier h = hold;
            if (h != null && h.getAsBoolean()) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN && onSwallow != null) onSwallow.run();
                return false;
            }
            return super.dispatchTouchEvent(e);
        }

        @Override
        public boolean dispatchKeyEvent(KeyEvent e) {
            java.util.function.BooleanSupplier h = hold;
            if (consumeHeldKey(heldKeys, e, h != null && h.getAsBoolean(), onSwallow)) return true;
            return super.dispatchKeyEvent(e);
        }

        void setText(String t) {
            text = t == null ? "" : t;
            lastRaw = null;
            setContentDescription(text);
            invalidate();
        }

        /** Its fill and label colour change straight over {@code ms} (at once with reduced motion). */
        void colours(int toBg, int toFg, Ticker t, boolean reduced, long ms) {
            if (colourRun != null) colourRun.cancel();
            int b0 = bg, f0 = fg;
            colourRun = t.tween(0, reduced ? IslandMotion.reduced(ms) : ms, IslandMotion.LINEAR, v -> {
                bg = blend(b0, toBg, v);
                fg = blend(f0, toFg, v);
                invalidate();
            }, null);
        }

        void spin(Ticker t, boolean reduced) {
            icon = SPIN;
            turn = 0;
            if (spinRun != null) spinRun.cancel();
            invalidate();
            if (!reduced) spinRun = t.add(ms -> {
                if (icon != SPIN) return false;
                turn = (ms % IslandMotion.SPINNER_TURN_MS) / (double) IslandMotion.SPINNER_TURN_MS;
                invalidate();
                return true;
            });
        }

        /** The check (good) or the cross, drawn in over 260 ms on standard; the label arrives from 4 dp to the left. */
        void mark(boolean good, Ticker t, boolean reduced) {
            icon = good ? CHECK : CROSS;
            if (spinRun != null) spinRun.cancel();
            drawn = 0;
            markRun = t.tween(0, reduced ? IslandMotion.reduced(IslandMotion.STROKE_MS) : IslandMotion.STROKE_MS, IslandMotion.STANDARD,
                    v -> { drawn = v; invalidate(); }, null);
            labelAlpha = 0;
            float dx = dp(getContext(), IslandMotion.LABEL_FROM_DX);
            t.tween(0, reduced ? IslandMotion.reduced(IslandMotion.LABEL_IN_MS) : IslandMotion.LABEL_IN_MS, IslandMotion.OUT, v -> {
                labelAlpha = (float) v;
                labelDx = reduced ? 0 : (float) (dx * (1 - v));
                invalidate();
            }, null);
        }

        /** Back to a plain icon (the fingerprint or none), nothing spinning. */
        void plain(int icon) {
            this.icon = icon;
            if (spinRun != null) spinRun.cancel();
            drawn = 1;
            labelAlpha = 1;
            labelDx = 0;
            invalidate();
        }

        /** As wide as its label and icon with 12 dp each side (at least its minimum width), 48 dp tall, where the
         *  parent lets it choose (Watch); in a ButtonRow it is given its span exactly. */
        @Override
        protected void onMeasure(int ws, int hs) {
            Context ctx = getContext();
            float iconPx = icon == NO_ICON ? 0 : dp(ctx, 20);
            float want = label.measureText(text) + iconPx + (iconPx > 0 ? dp(ctx, 8) : 0) + dp(ctx, 24);
            setMeasuredDimension(resolveSize(Math.max(getSuggestedMinimumWidth(), (int) Math.ceil(want)), ws),
                    resolveSize(Math.max(getSuggestedMinimumHeight(), Math.round(dp(ctx, 48))), hs));
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), rad = 17f * density;
            box.set(0, 0, w, h);
            fill.setColor(press > 0 ? blend(bg, brighten(bg, IslandMotion.PRESS_BRIGHTEN), press) : bg);
            c.drawRoundRect(box, rad, rad, fill);
            float iconPx = icon == FINGER ? 19f * density : icon == SPIN ? IslandMotion.SPINNER_DP * density : icon == SQUARE ? 12f * density
                    : icon == NO_ICON ? 0 : 20f * density;
            float gap = iconPx > 0 ? 8f * density : 0;
            float room = Math.max(0, w - 24f * density - iconPx - gap);
            if (lastRaw != text || room != lastRoom) {
                lastRaw = text;
                lastRoom = room;
                shownText = TextUtils.ellipsize(text, label, room, TextUtils.TruncateAt.END);
                shownWidth = label.measureText(shownText, 0, shownText.length());
            }
            CharSequence shown = shownText;
            float tw = shownWidth, x = (w - (iconPx + gap + tw)) / 2f, cy = h / 2f;
            float icx = x + iconPx / 2f;
            if (icon == FINGER) drawStroke(c, FINGER_PATH, icx, cy, iconPx, 1.9f, fg, 1);
            else if (icon == SPIN) drawSpinner(c, density, icx, cy, SPIN_TRACK, fg, turn);
            else if (icon == CHECK) drawStroke(c, CHECK_PATH, icx, cy, iconPx, 2.6f, fg, drawn);
            else if (icon == CROSS) drawStroke(c, CROSS_PATH, icx, cy, iconPx, 2.6f, fg, drawn);
            else if (icon == SQUARE) { // Stop's small square: 12 dp, corners 2.5 (the prototype's SQUARE)
                float half = iconPx / 2f, rr = 2.5f * density;
                box.set(icx - half, cy - half, icx + half, cy + half);
                fill.setColor(fg);
                c.drawRoundRect(box, rr, rr, fill);
            }
            label.setColor(fg);
            label.setAlpha(Math.round(Color.alpha(fg) * labelAlpha));
            label.getFontMetrics(fm);
            c.drawText(shown, 0, shown.length(), x + iconPx + gap + labelDx, cy - (fm.ascent + fm.descent) / 2f, label);
        }
    }

    /**
     * The 50 dp row the answer buttons sit in: two side by side split 36 % / 64 % with an 8 dp gap (LEFT, RIGHT), or one
     * across it (FULL). A button moves between spans by {@link #move} (laid out again each frame: it is the only view
     * that moves, and only while it moves); with an overshooting curve it may pass the row's edges, which the panel's
     * outline clips.
     */
    static final class ButtonRow extends ViewGroup {
        static final int LEFT = 0, RIGHT = 1, FULL = 2;
        private final float splitGapHalf, bounceMargin;
        private final int rowHeight;
        private final int[] spanBuf = new int[2];

        ButtonRow(Context c) {
            super(c);
            splitGapHalf = dp(c, IslandMotion.SPLIT_GAP) / 2f;
            bounceMargin = dp(c, IslandMotion.PAD - 4);
            rowHeight = Math.round(dp(c, 50));
            setClipChildren(false);
        }

        float left(int span, float w) {
            return span == RIGHT ? w * IslandMotion.SPLIT + splitGapHalf : 0;
        }

        float right(int span, float w) {
            return span == LEFT ? w * IslandMotion.SPLIT - splitGapHalf : w;
        }

        @Override
        protected void onMeasure(int ws, int hs) {
            int w = MeasureSpec.getSize(ws), h = rowHeight;
            setMeasuredDimension(w, h);
            for (int i = 0; i < getChildCount(); i++) measureAt(getChildAt(i), w, h);
        }

        @Override
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            for (int i = 0; i < getChildCount(); i++) place(getChildAt(i));
        }

        /** How far a growing button may bounce past the row: the card's side padding less 4 dp, so the overshoot of
         *  the back curve stays inside the card's edge. */
        float bounceRoom() {
            return bounceMargin;
        }

        private int[] span(Pill p, float w) {
            double l = IslandMotion.lerp(left(p.from, w), left(p.to, w), p.k), r = IslandMotion.lerp(right(p.from, w), right(p.to, w), p.k);
            float m = bounceRoom();
            l = Math.max(-m, l);
            r = Math.min(w + m, r);
            spanBuf[0] = (int) Math.round(l);
            spanBuf[1] = (int) Math.round(Math.max(l + 1, r));
            return spanBuf;
        }

        private void measureAt(View v, int w, int h) {
            if (!(v instanceof Pill)) return;
            int[] s = span((Pill) v, w);
            v.measure(MeasureSpec.makeMeasureSpec(s[1] - s[0], MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY));
        }

        void place(View v) {
            if (!(v instanceof Pill) || getWidth() == 0) return;
            int w = getWidth(), h = getHeight();
            int[] s = span((Pill) v, w);
            int l = s[0], r = s[1];
            if (v.getLeft() == l && v.getRight() == r && v.getTop() == 0 && v.getBottom() == h) return;
            v.measure(MeasureSpec.makeMeasureSpec(r - l, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY));
            v.layout(l, 0, r, h);
        }

        /** Moves {@code p} to {@code span} over {@code ms} on {@code curve} (at once with reduced motion). */
        void move(Pill p, int span, Ticker t, boolean reduced, long ms, IslandMotion.Curve curve) {
            if (p.moveRun != null) p.moveRun.cancel();
            p.from = p.to;
            p.to = span;
            p.k = 0;
            if (reduced || ms <= 0) {
                p.k = 1;
                place(p);
                return;
            }
            p.moveRun = t.tween(0, ms, curve, v -> {
                p.k = v;
                place(p);
            }, null);
        }
    }

    // ── the Progress state (design 5.3) ──

    /**
     * The task bar: one segment per task, 6 dp high, 4 dp apart, round ends. Done: green; current: gold, with a light
     * band crossing it every 1.6 s; to do: white 12 %; dropped: white 5 %. A task finishing fills green from the left,
     * swells and settles, and the next one turns gold a moment later. The view is 12 dp tall so a swell (to 170 %)
     * draws inside it; the panel gives it -3 dp margins above and below.
     */
    static final class TaskBar extends View {
        static final float VIEW_DP = 12;
        final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG), band = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF seg = new RectF();
        final Path clip = new Path();
        String states = "";
        /** Per segment: the green fill from the left (0..1), the gold's opacity (0..1), the height (1 = 6 dp). */
        double[] green = new double[0], gold = new double[0], height = new double[0];
        /** Where the current task's band is: its left edge as a share of the segment's width (-1..1). */
        double shim = -1;
        boolean shimOn;
        android.graphics.LinearGradient bandShader;
        final android.graphics.Matrix bandAt = new android.graphics.Matrix();
        final float segGap, segH;
        float bandW;

        TaskBar(Context c) {
            super(c);
            segGap = dp(c, IslandMotion.SEG_GAP_DP);
            segH = dp(c, IslandMotion.SEG_H_DP);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        /** The fill, swell and next-gold motions still running: a new task list cancels them first. */
        final java.util.ArrayList<Ticker.Handle> moving = new java.util.ArrayList<>();

        /** The task list now. With {@code animate}, a task that turned done fills and swells, and the next current one
         *  turns gold after it; a list that changed its length (or a first one) is just drawn. Each motion writes only
         *  to the arrays of its own list, and a newer list cancels the ones still running, so a list that shrinks or
         *  changes again mid-motion never reaches past its end or a segment the newer list drew. */
        void set(String now, Ticker t, boolean reduced, boolean animate) {
            if (now == null) now = "";
            if (now.equals(states)) return;
            for (Ticker.Handle m : moving) m.cancel();
            moving.clear();
            String old = states;
            states = now;
            int n = now.length();
            double[] g = new double[n], au = new double[n], h = new double[n];
            boolean same = animate && old.length() == n;
            boolean finished = false;
            for (int i = 0; i < n; i++) {
                char c = now.charAt(i), o = same ? old.charAt(i) : c;
                h[i] = 1;
                g[i] = c == 'd' ? 1 : 0;
                au[i] = c == 'a' ? 1 : 0;
                if (same && c == 'd' && o != 'd') {
                    finished = true;
                    g[i] = 0;
                    final int k = i;
                    long fill = reduced ? IslandMotion.reduced(IslandMotion.TASK_FILL_MS) : IslandMotion.TASK_FILL_MS;
                    moving.add(t.tween(0, fill, IslandMotion.STANDARD, v -> { g[k] = v; invalidate(); }, null));
                    if (!reduced) moving.add(t.tween(IslandMotion.TASK_SWELL_DELAY_MS, IslandMotion.TASK_SWELL_MS, IslandMotion.BACK, v -> {
                        h[k] = IslandMotion.swell(v);
                        invalidate();
                    }, () -> { h[k] = 1; invalidate(); }));
                }
            }
            if (same) for (int i = 0; i < n; i++) {
                if (now.charAt(i) != 'a' || old.charAt(i) == 'a') continue;
                au[i] = 0;
                final int k = i;
                long in = reduced ? IslandMotion.reduced(IslandMotion.TASK_NEXT_IN_MS) : IslandMotion.TASK_NEXT_IN_MS;
                moving.add(t.tween(finished && !reduced ? IslandMotion.TASK_NEXT_MS : 0, in, IslandMotion.OUT, v -> { au[k] = v; invalidate(); }, null));
            }
            green = g;
            gold = au;
            height = h;
            invalidate();
        }

        /** The current task's band, for as long as the panel is on screen; none with reduced motion. */
        Ticker.Handle shimmer(Ticker t, boolean reduced) {
            if (reduced) return null;
            shimOn = true;
            final boolean[] wasVisible = {false};
            return t.addPaced(Ticker.AMBIENT_STEP_MS, ms -> {
                shim = IslandMotion.shimmerAt(ms);
                boolean visible = shim > -1 && shim < 1;
                if (states.indexOf('a') >= 0 && (visible || wasVisible[0])) invalidate();
                wasVisible[0] = visible;
                return true;
            });
        }

        @Override
        protected void onDraw(Canvas c) {
            int n = states.length();
            if (n == 0) return;
            float gap = segGap, h = segH, cy = getHeight() / 2f;
            float w = (getWidth() - gap * (n - 1)) / n;
            for (int i = 0; i < n; i++) {
                char st = states.charAt(i);
                float x = i * (w + gap), hh = (float) (h * (i < height.length ? height[i] : 1));
                seg.set(x, cy - hh / 2f, x + w, cy + hh / 2f);
                float r = Math.min(hh, w) / 2f;
                paint.setShader(null);
                paint.setColor(st == 'x' ? SEG_DROPPED : SEG_TODO);
                c.drawRoundRect(seg, r, r, paint);
                double gr = i < green.length ? green[i] : 0, go = i < gold.length ? gold[i] : 0;
                if (gr <= 0 && go <= 0) continue;
                int save = c.save();
                clip.reset();
                clip.addRoundRect(seg, r, r, Path.Direction.CW);
                c.clipPath(clip);
                if (go > 0 && st == 'a') {
                    paint.setColor(blend(GOLD & 0x00FFFFFF, GOLD, go));
                    c.drawRect(seg, paint);
                    if (shimOn && shim > -1 && shim < 1) {
                        float bx = (float) (x + shim * w);
                        if (bandShader == null || bandW != w) { // one shader per width, moved by a matrix: nothing new per frame
                            bandW = w;
                            bandShader = new android.graphics.LinearGradient(0, 0, w, 0, new int[]{0, SHIMMER, 0}, null,
                                    android.graphics.Shader.TileMode.CLAMP);
                            band.setShader(bandShader);
                        }
                        bandAt.setTranslate(bx, 0);
                        bandShader.setLocalMatrix(bandAt);
                        c.drawRect(bx, seg.top, bx + w, seg.bottom, band);
                    }
                }
                if (gr > 0) {
                    paint.setColor(GREEN);
                    c.drawRect(seg.left, seg.top, (float) (seg.left + w * gr), seg.bottom, paint);
                }
                c.restoreToCount(save);
            }
        }
    }

    /** Without a task list: a 4 dp line with a soft gold band sweeping across it every 1.25 s; with reduced motion the
     *  band is still, in the middle. */
    static final class Sweep extends View {
        final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG), band = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF line = new RectF();
        /** The band's left edge, as a share of the width. */
        double at = (1 - IslandMotion.SWEEP_BAND) / 2;
        android.graphics.LinearGradient shader;
        final android.graphics.Matrix moved = new android.graphics.Matrix();
        float shaderW;

        Sweep(Context c) {
            super(c);
            track.setColor(SWEEP_TRACK);
            setOutlineProvider(new android.view.ViewOutlineProvider() {
                @Override
                public void getOutline(View view, android.graphics.Outline o) {
                    o.setRoundRect(0, 0, view.getWidth(), view.getHeight(), view.getHeight() / 2f);
                }
            });
            setClipToOutline(true);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        Ticker.Handle run(Ticker t, boolean reduced) {
            if (reduced) return null;
            return t.addPaced(Ticker.AMBIENT_STEP_MS, ms -> {
                at = IslandMotion.sweepAt(ms);
                invalidate();
                return true;
            });
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), r = h / 2f;
            line.set(0, 0, w, h);
            c.drawRoundRect(line, r, r, track);
            float bw = w * IslandMotion.SWEEP_BAND, bx = (float) (at * w);
            if (shader == null || shaderW != bw) { // one shader per width, moved by a matrix: nothing new per frame
                shaderW = bw;
                shader = new android.graphics.LinearGradient(0, 0, bw, 0, new int[]{GOLD & 0x00FFFFFF, GOLD, GOLD & 0x00FFFFFF},
                        null, android.graphics.Shader.TileMode.CLAMP);
                band.setShader(shader);
            }
            moved.setTranslate(bx, 0);
            shader.setLocalMatrix(moved);
            c.drawRoundRect(bx, 0, bx + bw, h, r, r, band);
        }
    }

    /** A short number that rolls, drawn right-aligned, with fixed words after it: the turn's running time on the right
     *  of the header ("1:24": 14 sp), and the task count under the bar ("2" + " of 5 tasks": 13 sp). Dim, tabular
     *  digits; changed digits roll upward when the number grows, downward when it shrinks. */
    static final class Clock extends View {
        final TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        final Paint.FontMetrics fm = new Paint.FontMetrics();
        final Roll roll = new Roll(this);
        String suffix = "";

        Clock(Context c, float sizeSp) {
            super(c);
            paint.setTextSize(sp(c, sizeSp));
            paint.setTypeface(weight(400));
            paint.setFontFeatureSettings("tnum");
            paint.setColor(DIM);
        }

        /** The number {@code t} (rolling {@code dir}: 1 up, -1 down) and the words after it. */
        void set(String t, String after, int dir, Ticker ticker, boolean reduced) {
            String a = after == null ? "" : after;
            boolean wider = t.length() != roll.text.length() || !a.equals(suffix);
            suffix = a;
            roll.set(t, dir, ticker, reduced);
            setContentDescription(t + a);
            if (wider) requestLayout();
            invalidate();
        }

        @Override
        protected void onMeasure(int ws, int hs) {
            String t = (roll.text.isEmpty() ? "0:00" : roll.text) + suffix;
            setMeasuredDimension((int) Math.ceil(paint.measureText(t)), (int) Math.ceil(paint.getFontSpacing()));
        }

        @Override
        protected void onDraw(Canvas c) {
            paint.getFontMetrics(fm);
            float sw = paint.measureText(suffix), tw = paint.measureText(roll.text), y = getHeight() / 2f - (fm.ascent + fm.descent) / 2f;
            roll.draw(c, paint, getWidth() - sw - tw / 2f, y);
            if (!suffix.isEmpty()) c.drawText(suffix, getWidth() - sw, y, paint);
        }
    }

    /** The live picture of the app Hermux uses: a square, corners 12 dp, the screen fitted on black. */
    static android.widget.ImageView picture(Context c) {
        android.widget.ImageView v = new android.widget.ImageView(c);
        v.setScaleType(android.widget.ImageView.ScaleType.CENTER_CROP);
        v.setBackgroundColor(Color.BLACK);
        float r = dp(c, IslandMotion.APP_PICTURE_R);
        v.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override
            public void getOutline(View view, android.graphics.Outline o) {
                o.setRoundRect(0, 0, view.getWidth(), view.getHeight(), r);
            }
        });
        v.setClipToOutline(true);
        v.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return v;
    }

    // ── pressing ──

    /**
     * A pressed button shrinks to 97 % and takes its pressed colour in 80 ms with no overshoot; released, its size
     * returns in 260 ms on back and its colour in {@code colourBackMs} straight (design 4, "Small parts"; the
     * prototype's release: 160 ms for a choice, 120 ms for a button). {@code scales} false keeps the size (the text
     * buttons only change their fill, as the prototype's .ip-tbtn). No ripple. {@code look} gets the press colour
     * (0 = up, 1 = down). With reduced motion nothing scales and the colour changes at once. Clicks still reach the
     * view.
     */
    static void press(View v, Ticker t, boolean reduced, boolean scales, long colourBackMs, DoubleConsumer look) {
        final Ticker.Handle[] run = {null, null};
        final double[] at = {0, 0}; // the size's press, the colour's press
        v.setOnTouchListener((view, e) -> {
            int a = e.getActionMasked();
            double to;
            if (a == MotionEvent.ACTION_DOWN) to = 1;
            else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) to = 0;
            else return false;
            if (!view.isEnabled()) return false;
            if (run[0] != null) run[0].cancel();
            if (run[1] != null) run[1].cancel();
            if (reduced) {
                at[1] = to;
                look.accept(to);
                return false;
            }
            boolean down = to > 0;
            if (scales) {
                double from = at[0];
                run[0] = t.tween(0, down ? IslandMotion.PRESS_MS : IslandMotion.RELEASE_MS,
                        down ? IslandMotion.STANDARD : IslandMotion.BACK, p -> {
                    double q = from + (to - from) * p;
                    at[0] = q;
                    float sc = (float) (1 - (1 - IslandMotion.PRESS_SCALE) * q);
                    view.setScaleX(sc);
                    view.setScaleY(sc);
                }, null);
            }
            double cFrom = at[1];
            run[1] = t.tween(0, down ? IslandMotion.PRESS_MS : colourBackMs, IslandMotion.LINEAR, p -> {
                double q = cFrom + (to - cFrom) * p;
                at[1] = q;
                look.accept(q);
            }, null);
            return false;
        });
    }

    // ── scrolling ──

    /** A ScrollView no taller than {@link #max}; while its content fits, it leaves touches to the panel (so a drag
     *  that starts on it moves the panel). */
    static final class MaxScroll extends ScrollView {
        /** The most it may be (px) by its own rule; {@link #max} is that, or less when the panel must fit. */
        int base = Integer.MAX_VALUE, max = Integer.MAX_VALUE;

        MaxScroll(Context c) {
            super(c);
            setVerticalScrollBarEnabled(true);
            setOverScrollMode(OVER_SCROLL_IF_CONTENT_SCROLLS);
            setClipToPadding(false);
        }

        boolean scrolls() {
            return canScrollVertically(1) || canScrollVertically(-1);
        }

        /** While its content is taller than it, the content is cut at its edges: it doesn't clip to its padding (a
         *  task bar's swell, a choice arriving from above may show past them while all fits), and the panel's column
         *  doesn't clip its children, so without this the hidden part would draw over the buttons below. */
        @Override
        protected void dispatchDraw(Canvas c) {
            if (!scrolls()) {
                super.dispatchDraw(c);
                return;
            }
            int at = c.save();
            c.clipRect(getScrollX(), getScrollY(), getScrollX() + getWidth(), getScrollY() + getHeight());
            super.dispatchDraw(c);
            c.restoreToCount(at);
        }

        @Override
        protected void onMeasure(int w, int h) {
            super.onMeasure(w, max == Integer.MAX_VALUE ? h : MeasureSpec.makeMeasureSpec(max, MeasureSpec.AT_MOST));
        }

        @Override
        public boolean onInterceptTouchEvent(MotionEvent e) {
            return scrolls() && super.onInterceptTouchEvent(e);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            return scrolls() && super.onTouchEvent(e);
        }
    }

    /**
     * The panel's content column. It is as tall as its content, at most {@link #maxH}; beyond that its scrolling parts
     * ({@link #flex}, in the order they give up room) shrink, so the header and the buttons stay on screen.
     */
    static final class Fit extends LinearLayout {
        int maxH = Integer.MAX_VALUE;
        final ArrayList<MaxScroll> flex = new ArrayList<>();
        int minFlex;

        Fit(Context c) {
            super(c);
            setOrientation(VERTICAL);
            minFlex = Math.round(dp(c, 48));
        }

        /** Content on its way out (a change of state): it takes no touch, key or focus, so an input in its last 100 ms
         *  can't answer the new question with the old choice; the touch goes on to what lies under it (the panel). */
        boolean blocked;
        /** Content on its way in (a change of state): monotonic hold anchored to {@link #fadeDone()}, blocking touch,
         *  activation keys and focus until the fade-in ends (and Allow for a reaction pause longer). */
        final IslandMotion.Hold hold = new IslandMotion.Hold();
        boolean holdFocused;
        Runnable releaseRun;
        final Runnable checkRelease = this::releaseIfDone;

        /** Starts the input hold for content arriving in place: monotonic clock, focus kept off its children until the
         *  hold ends. Anchored to {@link #fadeDone()}, not a bare postDelayed. */
        void beginHold() {
            hold.start(SystemClock.uptimeMillis());
            holdFocused = true;
            View f = findFocus();
            if (f != null) f.clearFocus();
            setDescendantFocusability(FOCUS_BLOCK_DESCENDANTS);
            removeCallbacks(checkRelease);
        }

        /** The fade-in has actually finished: anchors Allow's reaction pause to now and restores focus once the general
         *  hold is also over. */
        void fadeDone() {
            long now = SystemClock.uptimeMillis();
            hold.fadeDone(now);
            long rem = hold.remaining(now);
            removeCallbacks(checkRelease);
            if (rem <= 0) releaseIfDone();
            else postDelayed(checkRelease, rem);
        }

        void releaseIfDone() {
            if (blocked) return;
            if (holding()) {
                long rem = hold.remaining(SystemClock.uptimeMillis());
                if (rem > 0) postDelayed(checkRelease, rem);
                return;
            }
            if (holdFocused) {
                holdFocused = false;
                setDescendantFocusability(FOCUS_AFTER_DESCENDANTS);
            }
            Runnable r = releaseRun;
            releaseRun = null;
            if (r != null) r.run();
        }

        /** Runs {@code r} as soon as the general hold is over (at once when not holding). */
        void whenReleased(Runnable r) {
            if (!holding()) r.run();
            else releaseRun = r;
        }

        /** True while the general change-in-place hold is active (fading in, or before its monotonic deadline). */
        boolean holding() {
            return hold.holding(SystemClock.uptimeMillis());
        }

        /** True while Allow once / Allow this session is held (fading in, or before its post-fade reaction pause). */
        boolean holdingAllow() {
            return hold.holdingAllow(SystemClock.uptimeMillis());
        }

        /** Records an input swallowed during the hold, extending Allow's deadline briefly. */
        void swallowed() {
            hold.swallowed(SystemClock.uptimeMillis());
        }

        /** Stops this content taking touches: a touch already on one of its buttons is cancelled, and nothing in it can
         *  take the focus or be read out. */
        void block() {
            if (blocked) return;
            removeCallbacks(checkRelease);
            releaseRun = null;
            holdFocused = false;
            long now = SystemClock.uptimeMillis();
            MotionEvent c = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0, 0, 0);
            super.dispatchTouchEvent(c);
            c.recycle();
            blocked = true;
            View f = findFocus();
            if (f != null) f.clearFocus();
            setDescendantFocusability(FOCUS_BLOCK_DESCENDANTS);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }

        @Override
        protected void onDetachedFromWindow() {
            super.onDetachedFromWindow();
            removeCallbacks(checkRelease);
            releaseRun = null;
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent e) {
            if (blocked) return false;
            if (holding()) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) swallowed();
                return false;
            }
            return super.dispatchTouchEvent(e);
        }

        final IslandMotion.HeldKeys heldKeys = new IslandMotion.HeldKeys();

        @Override
        public boolean dispatchKeyEvent(KeyEvent e) {
            if (blocked) return true;
            if (consumeHeldKey(heldKeys, e, holding(), this::swallowed)) return true;
            return super.dispatchKeyEvent(e);
        }

        @Override
        protected void onMeasure(int w, int h) {
            int un = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED);
            for (MaxScroll f : flex) f.max = f.base;
            super.onMeasure(w, un);
            int excess = getMeasuredHeight() - maxH;
            if (excess <= 0) return;
            for (MaxScroll f : flex) {
                if (excess <= 0 || f.getVisibility() == GONE) continue;
                int cur = f.getMeasuredHeight(), allowed = Math.max(Math.min(cur, minFlex), cur - excess);
                if (allowed >= cur) continue;
                f.max = allowed;
                excess -= cur - allowed;
            }
            super.onMeasure(w, un);
        }
    }
}
