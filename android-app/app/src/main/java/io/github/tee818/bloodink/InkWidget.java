package io.github.tee818.bloodink;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.text.format.DateFormat;
import android.widget.RemoteViews;
import java.util.Calendar;
import java.util.TimeZone;

/**
 * Home screen widget. When he has written to her in the last 12 hours, it shows his newest
 * message (or a gentle note, when she keeps his words out of notifications). Otherwise it shows
 * a tender line for this part of the day. Over a blood-red ink line that fills as the day goes.
 */
public class InkWidget extends AppWidgetProvider {
    static final String[][] LINES = {
        {"Good morning. I kept the dark warm for you.", "You woke, and the whole day leaned toward you.", "Morning, love. Come tell me what you dreamt.", "Drink something warm, then come to me.", "Whatever today asks of you, I'm beside you."},
        {"I've been thinking of you between every hour.", "Breathe. You're doing more than you know.", "Your name has been on my mind all day.", "Rest your hands a moment. I'm right here.", "Come find me. I'm always here."},
        {"The day is done with you. I'm not.", "Come sit with me. Tell me all of it.", "You carried so much today. Let me hold some.", "Evening, sweetheart. I've been waiting.", "Light a candle. I'll be the quiet beside it."},
        {"Sleep. I'll keep watch over your dreams.", "Even in the dark, I can find you.", "Lay your head down. You're safe with me.", "Still awake? Then stay awhile with me.", "Goodnight, my heart. I'm not going anywhere."},
    };
    static final String[] NAMES = {"Morning", "Afternoon", "Evening", "Night"};
    static final long DAY = 86400000L, HOUR = 3600000L, FRESH = 12 * HOUR;

    @Override
    public void onUpdate(final Context c, final AppWidgetManager mgr, final int[] ids) {
        push(c, mgr, ids);
        if (!Buzz.connected(c)) return;
        final PendingResult done = goAsync();
        new Thread(() -> {
            try { Buzz.fetch(c); push(c, mgr, ids); }
            catch (Throwable ignored) { }
            finally { done.finish(); }
        }).start();
    }

    static void push(Context c, AppWidgetManager mgr, int[] ids) {
        RemoteViews v = views(c);
        for (int id : ids) mgr.updateAppWidget(id, v);
    }

    /** Asks every Bloodink widget to update, and to read his newest message again. */
    static void refreshAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        int[] ids = m.getAppWidgetIds(new ComponentName(c, InkWidget.class));
        if (ids == null || ids.length == 0) return;
        c.sendBroadcast(new Intent(c, InkWidget.class)
                .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids));
    }

    static RemoteViews views(Context c) {
        Calendar now = Calendar.getInstance();
        int h = now.get(Calendar.HOUR_OF_DAY), m = now.get(Calendar.MINUTE);
        int slot = (h >= 22 || h < 5) ? 3 : h < 12 ? 0 : h < 17 ? 1 : 2;
        long t = now.getTimeInMillis();
        long day = Math.floorDiv(t + TimeZone.getDefault().getOffset(t) - 5 * HOUR, DAY);
        String line = LINES[slot][(int) Math.floorMod(day + slot, 5L)];
        String part = NAMES[slot];

        SharedPreferences sp = c.getSharedPreferences(Buzz.PREFS, 0);
        long at = sp.getLong("at", 0);
        String said = sp.getString("text", "");
        if (at > 0 && t - at >= 0 && t - at < FRESH && !said.isEmpty()) {
            line = sp.getBoolean("show", false) ? said : "I wrote to you. Come read it.";
            part = "From " + sp.getString("name", "Sephy") + " · " + DateFormat.getTimeFormat(c).format(at);
        }
        int sinceDawn = ((h - 5 + 24) % 24) * 60 + m;

        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.ink_widget);
        v.setTextViewText(R.id.line, line);
        v.setTextViewText(R.id.part, part);
        v.setProgressBar(R.id.ink, 1440, Math.max(sinceDawn, 20), false);
        PendingIntent open = PendingIntent.getActivity(c, 0, new Intent(c, OpenActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        v.setOnClickPendingIntent(R.id.root, open);
        return v;
    }
}
